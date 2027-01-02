//+------------------------------------------------------------------+
//|                                   TradingIceberg_MT5_Bridge.mq5  |
//|                        Copyright 2026, TradingIceberg Terminal   |
//|                                    https://tradingiceberg.com    |
//+------------------------------------------------------------------+
#property copyright "TradingIceberg Terminal"
#property link      "https://tradingiceberg.com"
#property version   "1.2.0"
#property description "Zero-DLL MetaTrader 5 Bridge EA for TradingIceberg Desktop, Web & Mobile."
#property description "Streams UTC-aligned quotes, OHLC candles, account equity, positions, and executes orders."
#property strict

#include <Trade\Trade.mqh>

//--- Input parameters (pre-configured by TradingIceberg; editable in MT5 EA Properties)
input string InpBridgeUrl       = "http://127.0.0.1:41939"; // Bridge URL (Local 127.0.0.1 or Cloud Relay)
input string InpBridgeToken     = ""; // TradingIceberg Bridge Token (Bearer)
input bool   InpAllowLiveOrders = true; // Allow Live Order Execution (false = Data Feed Only)
input double InpMaxLotSize      = 5.00; // Safety Cap: Maximum Lots Per Order
input int    InpDeviationPoints = 30; // Max Slippage Deviation (points)
input ulong  InpMagicNumber     = 20260501; // TradingIceberg Order Magic Number
input int    InpPollIntervalMs  = 350; // Heartbeat & Command Poll Interval (ms)
input string InpSymbolSuffix    = ""; // Optional Broker Suffix (e.g. m, c, .pro)
input string InpWatchSymbols    = "XAUUSD,EURUSD,GBPUSD,USDJPY,USOIL,US30,NAS100"; // Default Symbols to Stream
input bool   InpShowChartHud    = true; // Show Live Connection HUD on Chart

//--- Runtime state
CTrade   g_trade;
string   g_bridgeBase      = "";
string   g_watchList[];
string   g_symCacheKey[];
string   g_symCacheVal[];
bool     g_isConnected     = false;
bool     g_inSync          = false;
int      g_lastHttpStatus  = 0;
int      g_lastErrorCode   = 0;
string   g_lastStatusMsg   = "Initializing...";
string   g_lastCommandLog  = "None";
ulong    g_lastTickPushMs  = 0;
ulong    g_lastSuccessMs   = 0;
int      g_heartbeatCount  = 0;
int      g_commandsRun     = 0;
int      g_ackChainDepth   = 0;
long     g_serverOffsetSec = 0;

//+------------------------------------------------------------------+
//| Utility: Trim whitespace & trailing slashes                      |
//+------------------------------------------------------------------+
string TrimStr(string s)
{
   StringTrimLeft(s);
   StringTrimRight(s);
   return s;
}

string NormalizeBaseUrl(string raw)
{
   string s = TrimStr(raw);
   while(StringLen(s) > 0 && StringSubstr(s, StringLen(s) - 1, 1) == "/")
      s = StringSubstr(s, 0, StringLen(s) - 1);
   return s;
}

//+------------------------------------------------------------------+
//| Utility: Broker server time -> exact UTC offset (15-min snapped) |
//+------------------------------------------------------------------+
long RefreshServerUtcOffsetSec()
{
   datetime srv = TimeCurrent();
   datetime gmt = TimeGMT();
   if(srv > 0 && gmt > 0)
   {
      long diff = (long)srv - (long)gmt;
      // Snap to nearest 15 minutes (900s) to absorb minor clock/network skew while preserving UTC+2/UTC+3/UTC+5:30
      long snapped = (long)MathRound((double)diff / 900.0) * 900;
      if(snapped >= -50400 && snapped <= 50400)
         g_serverOffsetSec = snapped;
   }
   return g_serverOffsetSec;
}

long ServerSecToUtcMs(long serverEpochSec)
{
   if(serverEpochSec <= 0) return 0;
   return (serverEpochSec - g_serverOffsetSec) * 1000;
}

long ServerMsToUtcMs(long serverEpochMs)
{
   if(serverEpochMs <= 0) return 0;
   return serverEpochMs - (g_serverOffsetSec * 1000);
}

//+------------------------------------------------------------------+
//| Utility: Escape text for JSON output                             |
//+------------------------------------------------------------------+
string JsonEscape(string raw)
{
   string out = raw;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   StringReplace(out, "\r", " ");
   StringReplace(out, "\n", " ");
   StringReplace(out, "\t", " ");
   return out;
}

string FormatNum(double v, int digits = 5)
{
   if(!MathIsValidNumber(v)) return "0";
   return DoubleToString(v, digits);
}

//+------------------------------------------------------------------+
//| Utility: Minimal zero-dependency flat JSON field extractors      |
//+------------------------------------------------------------------+
int JsonFindKeyPos(string json, string key)
{
   string pattern = "\"" + key + "\"";
   int patLen = StringLen(pattern);
   int len = StringLen(json);
   int pos = 0;
   while(pos < len)
   {
      int idx = StringFind(json, pattern, pos);
      if(idx < 0) return -1;
      // Ensure key is preceded by '{', ',', or whitespace (not embedded inside another string value)
      int prev = idx - 1;
      while(prev >= 0)
      {
         ushort pch = StringGetCharacter(json, prev);
         if(pch == ' ' || pch == '\t' || pch == '\r' || pch == '\n') { prev--; continue; }
         break;
      }
      int next = idx + patLen;
      while(next < len)
      {
         ushort nch = StringGetCharacter(json, next);
         if(nch == ' ' || nch == '\t' || nch == '\r' || nch == '\n') { next++; continue; }
         break;
      }
      bool validBefore = (prev < 0 || StringGetCharacter(json, prev) == '{' || StringGetCharacter(json, prev) == ',');
      bool validAfter  = (next < len && StringGetCharacter(json, next) == ':');
      if(validBefore && validAfter) return next; // return index of ':'
      pos = idx + patLen;
   }
   return -1;
}

bool JsonHasKey(string json, string key)
{
   return JsonFindKeyPos(json, key) >= 0;
}

string JsonExtractString(string json, string key)
{
   int colonPos = JsonFindKeyPos(json, key);
   if(colonPos < 0) return "";
   int len = StringLen(json);
   int p = colonPos + 1;
   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if(ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') { p++; continue; }
      break;
   }
   if(p >= len || StringGetCharacter(json, p) != '"') return "";
   p++; // skip opening quote
   string result = "";
   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if(ch == '\\' && p + 1 < len)
      {
         ushort nxt = StringGetCharacter(json, p + 1);
         if(nxt == '"' || nxt == '\\' || nxt == '/')
            result += ShortToString(nxt);
         else if(nxt == 'n')
            result += "\n";
         else if(nxt == 't')
            result += "\t";
         else
            result += ShortToString(nxt);
         p += 2;
         continue;
      }
      if(ch == '"') break;
      result += ShortToString(ch);
      p++;
   }
   return result;
}

double JsonExtractDouble(string json, string key, double fallback = 0.0)
{
   int colonPos = JsonFindKeyPos(json, key);
   if(colonPos < 0) return fallback;
   int len = StringLen(json);
   int p = colonPos + 1;
   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if(ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') { p++; continue; }
      break;
   }
   if(p >= len) return fallback;
   ushort first = StringGetCharacter(json, p);
   if(first == 'n' || first == 't' || first == 'f') return fallback; // null / bool
   if(first == '"')
   {
      string sVal = JsonExtractString(json, key);
      if(StringLen(sVal) == 0) return fallback;
      return StringToDouble(sVal);
   }
   int start = p;
   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if((ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '+' || ch == 'e' || ch == 'E')
      {
         p++;
         continue;
      }
      break;
   }
   if(p == start) return fallback;
   return StringToDouble(StringSubstr(json, start, p - start));
}

long JsonExtractLong(string json, string key, long fallback = 0)
{
   double val = JsonExtractDouble(json, key, (double)fallback);
   return (long)MathRound(val);
}

int JsonExtractArrayObjects(string json, string arrayKey, string &items[])
{
   ArrayResize(items, 0);
   int colonPos = JsonFindKeyPos(json, arrayKey);
   if(colonPos < 0) return 0;
   int bracketPos = StringFind(json, "[", colonPos + 1);
   if(bracketPos < 0) return 0;

   int len = StringLen(json);
   int p = bracketPos + 1;
   bool inStr = false;
   bool esc = false;
   int braceDepth = 0;
   int objStart = -1;

   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if(inStr)
      {
         if(esc) { esc = false; }
         else if(ch == '\\') { esc = true; }
         else if(ch == '"') { inStr = false; }
         p++;
         continue;
      }
      if(ch == '"') { inStr = true; p++; continue; }
      if(ch == ']' && braceDepth == 0) break;
      if(ch == '{')
      {
         if(braceDepth == 0) objStart = p;
         braceDepth++;
      }
      else if(ch == '}')
      {
         braceDepth--;
         if(braceDepth == 0 && objStart >= 0)
         {
            int idx = ArraySize(items);
            ArrayResize(items, idx + 1);
            items[idx] = StringSubstr(json, objStart, p - objStart + 1);
            objStart = -1;
         }
      }
      p++;
   }
   return ArraySize(items);
}

int JsonExtractStringArray(string json, string arrayKey, string &items[])
{
   ArrayResize(items, 0);
   int colonPos = JsonFindKeyPos(json, arrayKey);
   if(colonPos < 0) return 0;
   int bracketPos = StringFind(json, "[", colonPos + 1);
   if(bracketPos < 0) return 0;

   int len = StringLen(json);
   int p = bracketPos + 1;
   while(p < len)
   {
      ushort ch = StringGetCharacter(json, p);
      if(ch == ']') break;
      if(ch == '"')
      {
         p++;
         string val = "";
         while(p < len)
         {
            ushort c = StringGetCharacter(json, p);
            if(c == '\\' && p + 1 < len)
            {
               val += ShortToString(StringGetCharacter(json, p + 1));
               p += 2;
               continue;
            }
            if(c == '"') break;
            val += ShortToString(c);
            p++;
         }
         val = TrimStr(val);
         if(StringLen(val) > 0)
         {
            int idx = ArraySize(items);
            ArrayResize(items, idx + 1);
            items[idx] = val;
         }
      }
      p++;
   }
   return ArraySize(items);
}

//+------------------------------------------------------------------+
//| Symbol resolution with O(1) cache (handles XAUUSDm, .pro, .raw)  |
//+------------------------------------------------------------------+
string StripKnownSymbolSuffix(string raw)
{
   string s = TrimStr(raw);
   int dotIdx = StringFind(s, ".");
   if(dotIdx > 0) s = StringSubstr(s, 0, dotIdx);
   StringReplace(s, "+", "");
   StringReplace(s, "_", "");
   string upper = s;
   StringToUpper(upper);

   int uLen = StringLen(upper);
   if(uLen == 7)
   {
      string tail = StringSubstr(upper, 6, 1);
      if(tail == "M" || tail == "C" || tail == "I" || tail == "R" || tail == "E")
      {
         string base6 = StringSubstr(upper, 0, 6);
         if(StringFind(base6, "USD") >= 0 || StringFind(base6, "EUR") >= 0 ||
            StringFind(base6, "GBP") >= 0 || StringFind(base6, "JPY") >= 0 ||
            StringFind(base6, "XAU") >= 0 || StringFind(base6, "XAG") >= 0)
            return base6;
      }
   }
   if(upper == "GOLD") return "XAUUSD";
   if(upper == "SILVER") return "XAGUSD";
   if(upper == "XTIUSD" || upper == "WTI" || upper == "USOILM") return "USOIL";
   if(upper == "XBRUSD" || upper == "BRENT" || upper == "UKOILM") return "UKOIL";
   if(upper == "USTEC" || upper == "USTECM" || upper == "NDX100") return "NAS100";
   if(upper == "US30M" || upper == "DJ30" || upper == "WS30") return "US30";
   return upper;
}

bool TryActivateSymbol(string candidate)
{
   if(StringLen(candidate) == 0) return false;
   if(SymbolSelect(candidate, true))
      return true;
   return false;
}

void CacheBrokerSymbol(string key, string resolved)
{
   int sz = ArraySize(g_symCacheKey);
   for(int i = 0; i < sz; i++)
   {
      if(g_symCacheKey[i] == key)
      {
         g_symCacheVal[i] = resolved;
         return;
      }
   }
   if(sz >= 120) return;
   ArrayResize(g_symCacheKey, sz + 1);
   ArrayResize(g_symCacheVal, sz + 1);
   g_symCacheKey[sz] = key;
   g_symCacheVal[sz] = resolved;
}

string ResolveBrokerSymbol(string canonical)
{
   string clean = TrimStr(canonical);
   int colon = StringFind(clean, ":");
   if(colon >= 0) clean = StringSubstr(clean, colon + 1);
   StringToUpper(clean);
   if(StringLen(clean) == 0) return _Symbol;

   // O(1) cache lookup (avoids expensive SymbolsTotal() scan every heartbeat)
   for(int i = 0; i < ArraySize(g_symCacheKey); i++)
   {
      if(g_symCacheKey[i] == clean)
         return g_symCacheVal[i] == "__NONE__" ? "" : g_symCacheVal[i];
   }

   string found = "";

   // 1. User-configured suffix first (e.g. XAUUSD + m -> XAUUSDm)
   string userSuffix = TrimStr(InpSymbolSuffix);
   if(StringLen(userSuffix) > 0 && TryActivateSymbol(clean + userSuffix))
      found = clean + userSuffix;

   // 2. Exact match
   if(StringLen(found) == 0 && TryActivateSymbol(clean))
      found = clean;

   // 3. Common broker suffixes
   if(StringLen(found) == 0)
   {
      string suffixes[] = {"m", "c", ".m", ".pro", ".raw", ".ecn", ".a", ".i", "+", "_i", "micro"};
      for(int i = 0; i < ArraySize(suffixes); i++)
      {
         if(TryActivateSymbol(clean + suffixes[i])) { found = clean + suffixes[i]; break; }
      }
   }

   // 4. Common CFD aliases
   if(StringLen(found) == 0 && clean == "XAUUSD")
   {
      string goldAliases[] = {"GOLD", "GOLDm", "GOLD.pro", "XAUUSD.a"};
      for(int i = 0; i < ArraySize(goldAliases); i++)
         if(TryActivateSymbol(goldAliases[i])) { found = goldAliases[i]; break; }
   }
   else if(StringLen(found) == 0 && clean == "USOIL")
   {
      string oilAliases[] = {"USOILm", "XTIUSD", "XTIUSDm", "WTI", "WTIm", "CL"};
      for(int i = 0; i < ArraySize(oilAliases); i++)
         if(TryActivateSymbol(oilAliases[i])) { found = oilAliases[i]; break; }
   }
   else if(StringLen(found) == 0 && clean == "NAS100")
   {
      string nasAliases[] = {"USTEC", "USTECm", "NAS100m", "NAS100.pro", "NDX100"};
      for(int i = 0; i < ArraySize(nasAliases); i++)
         if(TryActivateSymbol(nasAliases[i])) { found = nasAliases[i]; break; }
   }
   else if(StringLen(found) == 0 && clean == "US30")
   {
      string dowAliases[] = {"US30m", "DJ30", "DJ30m", "WS30", "US30.pro"};
      for(int i = 0; i < ArraySize(dowAliases); i++)
         if(TryActivateSymbol(dowAliases[i])) { found = dowAliases[i]; break; }
   }

   // 5. Fallback prefix scan across all terminal symbols (runs at most once per symbol!)
   if(StringLen(found) == 0)
   {
      int total = SymbolsTotal(false);
      for(int i = 0; i < total; i++)
      {
         string name = SymbolName(i, false);
         string upperName = name;
         StringToUpper(upperName);
         if(StringFind(upperName, clean) == 0 && StringLen(upperName) <= StringLen(clean) + 5)
         {
            if(SymbolSelect(name, true)) { found = name; break; }
         }
      }
   }

   CacheBrokerSymbol(clean, StringLen(found) > 0 ? found : "__NONE__");
   return found;
}

//+------------------------------------------------------------------+
//| Watchlist helpers                                                |
//+------------------------------------------------------------------+
void AddWatchSymbolUnique(string sym)
{
   string clean = TrimStr(sym);
   if(StringLen(clean) == 0) return;
   StringToUpper(clean);
   for(int i = 0; i < ArraySize(g_watchList); i++)
   {
      if(g_watchList[i] == clean) return;
   }
   int idx = ArraySize(g_watchList);
   if(idx >= 40) return;
   ArrayResize(g_watchList, idx + 1);
   g_watchList[idx] = clean;
}

void SeedDefaultWatchlist()
{
   ArrayResize(g_watchList, 0);
   ArrayResize(g_symCacheKey, 0);
   ArrayResize(g_symCacheVal, 0);
   AddWatchSymbolUnique(StripKnownSymbolSuffix(_Symbol));
   string parts[];
   int count = StringSplit(InpWatchSymbols, ',', parts);
   for(int i = 0; i < count; i++)
      AddWatchSymbolUnique(parts[i]);
}

//+------------------------------------------------------------------+
//| Execution helpers: filling mode, lot & price normalization       |
//+------------------------------------------------------------------+
ENUM_ORDER_TYPE_FILLING ResolveFillingMode(string brokerSym)
{
   long filling = SymbolInfoInteger(brokerSym, SYMBOL_FILLING_MODE);
   if((filling & SYMBOL_FILLING_FOK) == SYMBOL_FILLING_FOK)
      return ORDER_FILLING_FOK;
   if((filling & SYMBOL_FILLING_IOC) == SYMBOL_FILLING_IOC)
      return ORDER_FILLING_IOC;
   return ORDER_FILLING_RETURN;
}

double NormalizeLots(string brokerSym, double rawLots)
{
   double minLot  = SymbolInfoDouble(brokerSym, SYMBOL_VOLUME_MIN);
   double maxLot  = SymbolInfoDouble(brokerSym, SYMBOL_VOLUME_MAX);
   double stepLot = SymbolInfoDouble(brokerSym, SYMBOL_VOLUME_STEP);
   if(minLot <= 0) minLot = 0.01;
   if(maxLot <= 0) maxLot = 100.0;
   if(stepLot <= 0) stepLot = 0.01;

   double capped = MathMin(rawLots, MathMin(maxLot, InpMaxLotSize));
   if(capped < minLot) capped = minLot;
   double steps = MathFloor((capped + stepLot * 0.5) / stepLot);
   double norm = steps * stepLot;
   if(norm < minLot) norm = minLot;
   return NormalizeDouble(norm, 4);
}

double NormalizePriceForSymbol(string brokerSym, double price)
{
   if(price <= 0) return 0.0;
   int digits = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
   double tickSize = SymbolInfoDouble(brokerSym, SYMBOL_TRADE_TICK_SIZE);
   if(tickSize > 0)
      price = MathRound(price / tickSize) * tickSize;
   return NormalizeDouble(price, digits);
}

ENUM_TIMEFRAMES MapTimeframeString(string tf)
{
   if(tf == "1m")  return PERIOD_M1;
   if(tf == "2m")  return PERIOD_M2;
   if(tf == "3m")  return PERIOD_M3;
   if(tf == "4m")  return PERIOD_M4;
   if(tf == "5m")  return PERIOD_M5;
   if(tf == "6m")  return PERIOD_M6;
   if(tf == "10m") return PERIOD_M10;
   if(tf == "12m") return PERIOD_M12;
   if(tf == "15m") return PERIOD_M15;
   if(tf == "20m") return PERIOD_M20;
   if(tf == "30m") return PERIOD_M30;
   if(tf == "1h")  return PERIOD_H1;
   if(tf == "2h")  return PERIOD_H2;
   if(tf == "3h")  return PERIOD_H3;
   if(tf == "4h")  return PERIOD_H4;
   if(tf == "6h")  return PERIOD_H6;
   if(tf == "8h")  return PERIOD_H8;
   if(tf == "12h") return PERIOD_H12;
   if(tf == "1D")  return PERIOD_D1;
   if(tf == "1W")  return PERIOD_W1;
   if(tf == "1M")  return PERIOD_MN1;
   return PERIOD_M15;
}

//+------------------------------------------------------------------+
//| Build JSON snapshot for POST /ea/heartbeat                       |
//+------------------------------------------------------------------+
string BuildQuoteJsonObject(string canonicalSym, string brokerSym)
{
   MqlTick tick;
   if(!SymbolInfoTick(brokerSym, tick) || (tick.bid <= 0 && tick.ask <= 0))
      return "";
   int digits = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
   double bid = tick.bid > 0 ? tick.bid : tick.ask;
   double ask = tick.ask > 0 ? tick.ask : tick.bid;
   double mid = (bid + ask) * 0.5;
   double spread = MathMax(0.0, ask - bid);
   long rawMs = tick.time_msc > 0 ? tick.time_msc : (long)tick.time * 1000;
   long utcMs = ServerMsToUtcMs(rawMs);

   return "{"
      + "\"symbol\":\"" + JsonEscape(canonicalSym) + "\","
      + "\"brokerSymbol\":\"" + JsonEscape(brokerSym) + "\","
      + "\"bid\":" + FormatNum(bid, digits) + ","
      + "\"ask\":" + FormatNum(ask, digits) + ","
      + "\"mid\":" + FormatNum(mid, digits) + ","
      + "\"spread\":" + FormatNum(spread, digits) + ","
      + "\"digits\":" + IntegerToString(digits) + ","
      + "\"timeMs\":" + IntegerToString(utcMs)
      + "}";
}

string BuildHeartbeatPayload()
{
   RefreshServerUtcOffsetSec();

   long login       = AccountInfoInteger(ACCOUNT_LOGIN);
   long leverage    = AccountInfoInteger(ACCOUNT_LEVERAGE);
   long tradeMode   = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   bool tradeAllowed = (AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0)
                       && (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) != 0)
                       && InpAllowLiveOrders;
   string modeStr   = tradeMode == ACCOUNT_TRADE_MODE_REAL ? "REAL"
                    : (tradeMode == ACCOUNT_TRADE_MODE_CONTEST ? "CONTEST" : "DEMO");

   string accJson = "{"
      + "\"login\":\"" + IntegerToString(login) + "\","
      + "\"server\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\","
      + "\"broker\":\"" + JsonEscape(AccountInfoString(ACCOUNT_COMPANY)) + "\","
      + "\"name\":\"" + JsonEscape(AccountInfoString(ACCOUNT_NAME)) + "\","
      + "\"currency\":\"" + JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)) + "\","
      + "\"balance\":" + FormatNum(AccountInfoDouble(ACCOUNT_BALANCE), 2) + ","
      + "\"equity\":" + FormatNum(AccountInfoDouble(ACCOUNT_EQUITY), 2) + ","
      + "\"margin\":" + FormatNum(AccountInfoDouble(ACCOUNT_MARGIN), 2) + ","
      + "\"freeMargin\":" + FormatNum(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) + ","
      + "\"marginLevel\":" + FormatNum(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL), 2) + ","
      + "\"profit\":" + FormatNum(AccountInfoDouble(ACCOUNT_PROFIT), 2) + ","
      + "\"leverage\":" + IntegerToString(leverage) + ","
      + "\"tradeMode\":\"" + modeStr + "\","
      + "\"tradeAllowed\":" + (tradeAllowed ? "true" : "false")
      + "}";

   // Collect UTC quotes for watchlist symbols
   string quotesJson = "[";
   bool firstQuote = true;
   for(int i = 0; i < ArraySize(g_watchList); i++)
   {
      string canonical = g_watchList[i];
      string brokerSym = ResolveBrokerSymbol(canonical);
      if(StringLen(brokerSym) == 0) continue;
      string qObj = BuildQuoteJsonObject(canonical, brokerSym);
      if(StringLen(qObj) == 0) continue;
      if(!firstQuote) quotesJson += ",";
      quotesJson += qObj;
      firstQuote = false;
   }
   quotesJson += "]";

   // Collect live open positions
   string posJson = "[";
   int posTotal = PositionsTotal();
   bool firstPos = true;
   for(int i = 0; i < posTotal; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0 || !PositionSelectByTicket(ticket)) continue;
      string brokerSym = PositionGetString(POSITION_SYMBOL);
      string canonical = StripKnownSymbolSuffix(brokerSym);
      int digits = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
      long pType = PositionGetInteger(POSITION_TYPE);
      string side = (pType == POSITION_TYPE_SELL) ? "SELL" : "BUY";
      long rawOpenMs = PositionGetInteger(POSITION_TIME_MSC);
      if(rawOpenMs <= 0) rawOpenMs = PositionGetInteger(POSITION_TIME) * 1000;
      long openUtcMs = ServerMsToUtcMs(rawOpenMs);

      if(!firstPos) posJson += ",";
      posJson += "{"
         + "\"ticket\":\"" + IntegerToString((long)ticket) + "\","
         + "\"symbol\":\"" + JsonEscape(canonical) + "\","
         + "\"brokerSymbol\":\"" + JsonEscape(brokerSym) + "\","
         + "\"side\":\"" + side + "\","
         + "\"volume\":" + FormatNum(PositionGetDouble(POSITION_VOLUME), 4) + ","
         + "\"openPrice\":" + FormatNum(PositionGetDouble(POSITION_PRICE_OPEN), digits) + ","
         + "\"currentPrice\":" + FormatNum(PositionGetDouble(POSITION_PRICE_CURRENT), digits) + ","
         + "\"stopLoss\":" + FormatNum(PositionGetDouble(POSITION_SL), digits) + ","
         + "\"takeProfit\":" + FormatNum(PositionGetDouble(POSITION_TP), digits) + ","
         + "\"profit\":" + FormatNum(PositionGetDouble(POSITION_PROFIT), 2) + ","
         + "\"swap\":" + FormatNum(PositionGetDouble(POSITION_SWAP), 2) + ","
         + "\"magic\":" + IntegerToString(PositionGetInteger(POSITION_MAGIC)) + ","
         + "\"comment\":\"" + JsonEscape(PositionGetString(POSITION_COMMENT)) + "\","
         + "\"openTimeMs\":" + IntegerToString(openUtcMs)
         + "}";
      firstPos = false;
   }
   posJson += "]";

   // Collect active pending orders
   string ordJson = "[";
   int ordTotal = OrdersTotal();
   bool firstOrd = true;
   for(int i = 0; i < ordTotal; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0 || !OrderSelect(ticket)) continue;
      string brokerSym = OrderGetString(ORDER_SYMBOL);
      string canonical = StripKnownSymbolSuffix(brokerSym);
      int digits = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
      long oType = OrderGetInteger(ORDER_TYPE);
      string side = (oType == ORDER_TYPE_SELL || oType == ORDER_TYPE_SELL_LIMIT ||
                     oType == ORDER_TYPE_SELL_STOP || oType == ORDER_TYPE_SELL_STOP_LIMIT) ? "SELL" : "BUY";
      string kind = "LIMIT";
      if(oType == ORDER_TYPE_BUY_STOP || oType == ORDER_TYPE_SELL_STOP ||
         oType == ORDER_TYPE_BUY_STOP_LIMIT || oType == ORDER_TYPE_SELL_STOP_LIMIT)
         kind = "STOP";
      long rawSetupMs = OrderGetInteger(ORDER_TIME_SETUP_MSC);
      if(rawSetupMs <= 0) rawSetupMs = OrderGetInteger(ORDER_TIME_SETUP) * 1000;
      long setupUtcMs = ServerMsToUtcMs(rawSetupMs);

      if(!firstOrd) ordJson += ",";
      ordJson += "{"
         + "\"ticket\":\"" + IntegerToString((long)ticket) + "\","
         + "\"symbol\":\"" + JsonEscape(canonical) + "\","
         + "\"brokerSymbol\":\"" + JsonEscape(brokerSym) + "\","
         + "\"side\":\"" + side + "\","
         + "\"orderType\":\"" + kind + "\","
         + "\"volume\":" + FormatNum(OrderGetDouble(ORDER_VOLUME_CURRENT), 4) + ","
         + "\"price\":" + FormatNum(OrderGetDouble(ORDER_PRICE_OPEN), digits) + ","
         + "\"stopLoss\":" + FormatNum(OrderGetDouble(ORDER_SL), digits) + ","
         + "\"takeProfit\":" + FormatNum(OrderGetDouble(ORDER_TP), digits) + ","
         + "\"magic\":" + IntegerToString(OrderGetInteger(ORDER_MAGIC)) + ","
         + "\"comment\":\"" + JsonEscape(OrderGetString(ORDER_COMMENT)) + "\","
         + "\"createdAtMs\":" + IntegerToString(setupUtcMs)
         + "}";
      firstOrd = false;
   }
   ordJson += "]";

   long sentAtMs = (long)TimeGMT() * 1000;
   return "{"
      + "\"eaVersion\":\"1.2.0\","
      + "\"sentAtMs\":" + IntegerToString(sentAtMs) + ","
      + "\"serverOffsetSec\":" + IntegerToString(g_serverOffsetSec) + ","
      + "\"account\":" + accJson + ","
      + "\"quotes\":" + quotesJson + ","
      + "\"positions\":" + posJson + ","
      + "\"orders\":" + ordJson
      + "}";
}

//+------------------------------------------------------------------+
//| HTTP POST helper via native MQL5 WebRequest()                    |
//+------------------------------------------------------------------+
bool HttpPostJson(string endpointPath, string bodyJson, string &responseText, int timeoutMs = 4500)
{
   responseText = "";
   if(StringLen(g_bridgeBase) == 0)
   {
      g_lastStatusMsg = "Bridge URL is empty.";
      return false;
   }

   string url = g_bridgeBase + endpointPath;
   string headers = "Content-Type: application/json\r\n"
                  + "Accept: application/json\r\n"
                  + "X-Insiderview-EA-Version: 1.2.0\r\n";
   string cleanTok = TrimStr(InpBridgeToken);
   if(StringLen(cleanTok) > 0)
      headers += "Authorization: Bearer " + cleanTok + "\r\n";

   uchar postData[];
   int bodyBytes = StringToCharArray(bodyJson, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(bodyBytes > 0 && postData[bodyBytes - 1] == 0)
      ArrayResize(postData, bodyBytes - 1);

   uchar result[];
   string responseHeaders = "";
   ResetLastError();
   int status = WebRequest("POST", url, headers, timeoutMs, postData, result, responseHeaders);
   g_lastHttpStatus = status;

   if(status == -1)
   {
      int err = GetLastError();
      g_lastErrorCode = err;
      if(err == 4014 || err == 5200)
         g_lastStatusMsg = "Add http://127.0.0.1:41939 to MT5 -> Tools -> Options -> Expert Advisors -> Allow WebRequest";
      else
         g_lastStatusMsg = "WebRequest failed (err=" + IntegerToString(err) + ") -> check bridge running";
      return false;
   }

   responseText = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(status >= 200 && status < 300)
   {
      g_lastErrorCode = 0;
      return true;
   }

   if(status == 401 || status == 403)
      g_lastStatusMsg = "Auth rejected (HTTP " + IntegerToString(status) + ") — check InpBridgeToken";
   else if(status == 429)
      g_lastStatusMsg = "Rate limited (HTTP 429) — backing off";
   else
      g_lastStatusMsg = "Bridge HTTP " + IntegerToString(status);
   return false;
}

//+------------------------------------------------------------------+
//| Post command execution acknowledgment back to bridge             |
//+------------------------------------------------------------------+
void SendCommandAck(string commandId, bool ok, long retcode, string message, string extraFieldsJson = "")
{
   string payload = "{"
      + "\"commandId\":\"" + JsonEscape(commandId) + "\","
      + "\"ok\":" + (ok ? "true" : "false") + ","
      + "\"retcode\":" + IntegerToString(retcode) + ","
      + "\"message\":\"" + JsonEscape(message) + "\"";
   if(StringLen(extraFieldsJson) > 0)
      payload += "," + extraFieldsJson;
   payload += "}";

   string resp = "";
   if(HttpPostJson("/ea/ack", payload, resp, 4000) && g_ackChainDepth < 4)
   {
      // Pipelined drain: immediately execute queued commands returned in /ea/ack with 0ms timer wait
      string chained[];
      int nextCount = JsonExtractArrayObjects(resp, "commands", chained);
      if(nextCount > 0)
      {
         g_ackChainDepth++;
         for(int i = 0; i < nextCount; i++)
            ExecuteBridgeCommand(chained[i]);
         g_ackChainDepth--;
      }
   }
}

//+------------------------------------------------------------------+
//| Execute queued commands from Insiderview                         |
//+------------------------------------------------------------------+
void ExecuteBridgeCommand(string cmdJson)
{
   string cmdId  = JsonExtractString(cmdJson, "id");
   string action = JsonExtractString(cmdJson, "action");
   if(StringLen(cmdId) == 0 || StringLen(action) == 0) return;

   g_commandsRun++;
   g_lastCommandLog = action + " (" + cmdId + ")";

   // 1. GET_QUOTE (read-only)
   if(action == "GET_QUOTE")
   {
      string sym = JsonExtractString(cmdJson, "symbol");
      AddWatchSymbolUnique(sym);
      string brokerSym = ResolveBrokerSymbol(sym);
      if(StringLen(brokerSym) == 0)
      {
         SendCommandAck(cmdId, false, 4301, "Symbol not found in MT5 Market Watch: " + sym);
         return;
      }
      string qObj = BuildQuoteJsonObject(StripKnownSymbolSuffix(brokerSym), brokerSym);
      if(StringLen(qObj) == 0)
      {
         SendCommandAck(cmdId, false, 4302, "No live tick available yet for " + brokerSym);
         return;
      }
      SendCommandAck(cmdId, true, 0, "Quote fetched", "\"quote\":" + qObj);
      return;
   }

   // 2. GET_CANDLES (read-only CopyRates with UTC conversion & optional endTimeMs pagination)
   if(action == "GET_CANDLES")
   {
      string sym = JsonExtractString(cmdJson, "symbol");
      string tfStr = JsonExtractString(cmdJson, "timeframe");
      if(StringLen(tfStr) == 0) tfStr = "15m";
      int limit = (int)JsonExtractLong(cmdJson, "limit", 400);
      if(limit < 10) limit = 10;
      if(limit > 2000) limit = 2000;
      long endTimeUtcMs = JsonExtractLong(cmdJson, "endTimeMs", 0);

      AddWatchSymbolUnique(sym);
      string brokerSym = ResolveBrokerSymbol(sym);
      if(StringLen(brokerSym) == 0)
      {
         SendCommandAck(cmdId, false, 4301, "Symbol not found in MT5: " + sym);
         return;
      }

      RefreshServerUtcOffsetSec();
      ENUM_TIMEFRAMES tf = MapTimeframeString(tfStr);
      MqlRates rates[];
      ArraySetAsSeries(rates, false);
      int copied = 0;
      if(endTimeUtcMs > 0)
      {
         datetime endServerTime = (datetime)((endTimeUtcMs / 1000) + g_serverOffsetSec);
         copied = CopyRates(brokerSym, tf, endServerTime, limit, rates);
      }
      else
      {
         copied = CopyRates(brokerSym, tf, 0, limit, rates);
      }

      if(copied <= 0)
      {
         SendCommandAck(cmdId, false, (long)GetLastError(), "CopyRates returned 0 bars for " + brokerSym + " " + tfStr);
         return;
      }

      int digits = (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS);
      // Chunked O(N) JSON builder avoids O(N^2) string reallocation on 1000-2000 bar histories
      string bars = "[";
      string chunk = "";
      int chunkCount = 0;
      for(int i = 0; i < copied; i++)
      {
         if(i > 0) chunk += ",";
         long openUtcMs = ServerSecToUtcMs((long)rates[i].time);
         chunk += "["
            + IntegerToString(openUtcMs) + ","
            + FormatNum(rates[i].open, digits) + ","
            + FormatNum(rates[i].high, digits) + ","
            + FormatNum(rates[i].low, digits) + ","
            + FormatNum(rates[i].close, digits) + ","
            + IntegerToString((long)rates[i].tick_volume)
            + "]";
         chunkCount++;
         if(chunkCount >= 40)
         {
            bars += chunk;
            chunk = "";
            chunkCount = 0;
         }
      }
      if(chunkCount > 0) bars += chunk;
      bars += "]";

      string extra = "\"symbol\":\"" + JsonEscape(StripKnownSymbolSuffix(brokerSym)) + "\","
                   + "\"brokerSymbol\":\"" + JsonEscape(brokerSym) + "\","
                   + "\"timeframe\":\"" + JsonEscape(tfStr) + "\","
                   + "\"digits\":" + IntegerToString(digits) + ","
                   + "\"candles\":" + bars;
      SendCommandAck(cmdId, true, 0, "Copied " + IntegerToString(copied) + " UTC bars", extra);
      return;
   }

   // Guard: all trade mutations require InpAllowLiveOrders == true AND AutoTrading enabled
   if(!InpAllowLiveOrders)
   {
      SendCommandAck(cmdId, false, 10026, "MT5 EA is in Data Feed Only mode (set InpAllowLiveOrders=true to trade).");
      return;
   }
   if(TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) == 0 || AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) == 0)
   {
      SendCommandAck(cmdId, false, 10027, "Enable Algo Trading in MetaTrader 5 toolbar before placing live orders.");
      return;
   }

   // 3. PLACE_ORDER
   if(action == "PLACE_ORDER")
   {
      string sym       = JsonExtractString(cmdJson, "symbol");
      string side      = JsonExtractString(cmdJson, "side");
      string orderType = JsonExtractString(cmdJson, "orderType");
      string clientId  = JsonExtractString(cmdJson, "clientOrderId");
      double qty       = JsonExtractDouble(cmdJson, "qty", 0.0);
      double price     = JsonExtractDouble(cmdJson, "price", 0.0);
      double sl        = JsonExtractDouble(cmdJson, "stopLoss", 0.0);
      double tp        = JsonExtractDouble(cmdJson, "takeProfit", 0.0);

      StringToUpper(side);
      StringToUpper(orderType);
      if(StringLen(orderType) == 0) orderType = "MARKET";

      if(qty <= 0 || qty > InpMaxLotSize)
      {
         SendCommandAck(cmdId, false, 10014, "Volume rejected by EA safety cap (max " + DoubleToString(InpMaxLotSize, 2) + " lots).");
         return;
      }

      string brokerSym = ResolveBrokerSymbol(sym);
      if(StringLen(brokerSym) == 0)
      {
         SendCommandAck(cmdId, false, 4301, "Symbol not found on MT5 broker: " + sym);
         return;
      }

      double normLots = NormalizeLots(brokerSym, qty);
      double normSl   = NormalizePriceForSymbol(brokerSym, sl);
      double normTp   = NormalizePriceForSymbol(brokerSym, tp);
      double normPx   = NormalizePriceForSymbol(brokerSym, price);
      string comment  = StringLen(clientId) > 0 ? ("TI:" + StringSubstr(clientId, 0, 24)) : "TradingIceberg";

      g_trade.SetExpertMagicNumber(InpMagicNumber);
      g_trade.SetDeviationInPoints((ulong)InpDeviationPoints);
      g_trade.SetTypeFilling(ResolveFillingMode(brokerSym));

      bool sent = false;
      if(orderType == "MARKET")
      {
         if(side == "SELL")
            sent = g_trade.Sell(normLots, brokerSym, 0.0, normSl, normTp, comment);
         else
            sent = g_trade.Buy(normLots, brokerSym, 0.0, normSl, normTp, comment);
      }
      else if(orderType == "LIMIT")
      {
         if(normPx <= 0)
         {
            SendCommandAck(cmdId, false, 10015, "Limit order requires a positive price.");
            return;
         }
         if(side == "SELL")
            sent = g_trade.SellLimit(normLots, normPx, brokerSym, normSl, normTp, ORDER_TIME_GTC, 0, comment);
         else
            sent = g_trade.BuyLimit(normLots, normPx, brokerSym, normSl, normTp, ORDER_TIME_GTC, 0, comment);
      }
      else if(orderType == "STOP")
      {
         if(normPx <= 0)
         {
            SendCommandAck(cmdId, false, 10015, "Stop order requires a positive trigger price.");
            return;
         }
         if(side == "SELL")
            sent = g_trade.SellStop(normLots, normPx, brokerSym, normSl, normTp, ORDER_TIME_GTC, 0, comment);
         else
            sent = g_trade.BuyStop(normLots, normPx, brokerSym, normSl, normTp, ORDER_TIME_GTC, 0, comment);
      }
      else
      {
         SendCommandAck(cmdId, false, 10013, "Unsupported orderType: " + orderType);
         return;
      }

      uint rc = g_trade.ResultRetcode();
      ulong ordTicket = g_trade.ResultOrder();
      ulong dealTicket = g_trade.ResultDeal();
      double fillPrice = g_trade.ResultPrice();
      string rcDesc = g_trade.ResultRetcodeDescription();
      bool isDone = sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL);

      string extra = "\"ticket\":\"" + IntegerToString((long)ordTicket) + "\","
                   + "\"deal\":\"" + IntegerToString((long)dealTicket) + "\","
                   + "\"price\":" + FormatNum(fillPrice, (int)SymbolInfoInteger(brokerSym, SYMBOL_DIGITS));
      SendCommandAck(cmdId, isDone, (long)rc, rcDesc, extra);
      return;
   }

   // 4. MODIFY_ORDER (preserves omitted fields safely)
   if(action == "MODIFY_ORDER")
   {
      ulong ticket = (ulong)JsonExtractLong(cmdJson, "ticket", 0);
      if(ticket == 0 || !OrderSelect(ticket))
      {
         SendCommandAck(cmdId, false, 10013, "Pending order ticket not found: " + IntegerToString((long)ticket));
         return;
      }
      string brokerSym = OrderGetString(ORDER_SYMBOL);
      double curPx = OrderGetDouble(ORDER_PRICE_OPEN);
      double curSl = OrderGetDouble(ORDER_SL);
      double curTp = OrderGetDouble(ORDER_TP);
      double newPx = JsonHasKey(cmdJson, "price") ? JsonExtractDouble(cmdJson, "price", curPx) : curPx;
      double newSl = JsonHasKey(cmdJson, "stopLoss") ? JsonExtractDouble(cmdJson, "stopLoss", 0.0) : curSl;
      double newTp = JsonHasKey(cmdJson, "takeProfit") ? JsonExtractDouble(cmdJson, "takeProfit", 0.0) : curTp;

      bool ok = g_trade.OrderModify(
         ticket,
         NormalizePriceForSymbol(brokerSym, newPx > 0 ? newPx : curPx),
         NormalizePriceForSymbol(brokerSym, newSl),
         NormalizePriceForSymbol(brokerSym, newTp),
         ORDER_TIME_GTC,
         0
      );
      SendCommandAck(cmdId, ok, (long)g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription(), "\"ticket\":\"" + IntegerToString((long)ticket) + "\"");
      return;
   }

   // 5. CANCEL_ORDER
   if(action == "CANCEL_ORDER")
   {
      ulong ticket = (ulong)JsonExtractLong(cmdJson, "ticket", 0);
      if(ticket == 0)
      {
         SendCommandAck(cmdId, false, 10013, "Order ticket is required.");
         return;
      }
      bool ok = g_trade.OrderDelete(ticket);
      SendCommandAck(cmdId, ok, (long)g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription(), "\"ticket\":\"" + IntegerToString((long)ticket) + "\"");
      return;
   }

   // 6. MODIFY_POSITION_SLTP (preserves existing SL or TP if the other field is omitted!)
   if(action == "MODIFY_POSITION_SLTP")
   {
      ulong ticket = (ulong)JsonExtractLong(cmdJson, "ticket", 0);
      if(ticket == 0 || !PositionSelectByTicket(ticket))
      {
         SendCommandAck(cmdId, false, 10036, "Open position ticket not found: " + IntegerToString((long)ticket));
         return;
      }
      string brokerSym = PositionGetString(POSITION_SYMBOL);
      double curSl = PositionGetDouble(POSITION_SL);
      double curTp = PositionGetDouble(POSITION_TP);
      double rawSl = JsonHasKey(cmdJson, "stopLoss") ? JsonExtractDouble(cmdJson, "stopLoss", 0.0) : curSl;
      double rawTp = JsonHasKey(cmdJson, "takeProfit") ? JsonExtractDouble(cmdJson, "takeProfit", 0.0) : curTp;
      double newSl = NormalizePriceForSymbol(brokerSym, rawSl);
      double newTp = NormalizePriceForSymbol(brokerSym, rawTp);
      bool ok = g_trade.PositionModify(ticket, newSl, newTp);
      SendCommandAck(cmdId, ok, (long)g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription(), "\"ticket\":\"" + IntegerToString((long)ticket) + "\"");
      return;
   }

   // 7. CLOSE_POSITION
   if(action == "CLOSE_POSITION")
   {
      ulong ticket = (ulong)JsonExtractLong(cmdJson, "ticket", 0);
      double partialVol = JsonExtractDouble(cmdJson, "volume", 0.0);
      if(ticket == 0 || !PositionSelectByTicket(ticket))
      {
         SendCommandAck(cmdId, false, 10036, "Open position ticket not found: " + IntegerToString((long)ticket));
         return;
      }
      string brokerSym = PositionGetString(POSITION_SYMBOL);
      g_trade.SetDeviationInPoints((ulong)InpDeviationPoints);
      g_trade.SetTypeFilling(ResolveFillingMode(brokerSym));

      bool ok = false;
      double posVol = PositionGetDouble(POSITION_VOLUME);
      if(partialVol > 0 && partialVol < posVol)
         ok = g_trade.PositionClosePartial(ticket, NormalizeLots(brokerSym, partialVol), (ulong)InpDeviationPoints);
      else
         ok = g_trade.PositionClose(ticket, (ulong)InpDeviationPoints);

      SendCommandAck(cmdId, ok, (long)g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription(), "\"ticket\":\"" + IntegerToString((long)ticket) + "\"");
      return;
   }

   SendCommandAck(cmdId, false, 10013, "Unknown bridge action: " + action);
}

//+------------------------------------------------------------------+
//| Chart HUD overlay                                                |
//+------------------------------------------------------------------+
void RenderChartHud()
{
   if(!InpShowChartHud) return;
   string modeLabel = InpAllowLiveOrders ? "DATA + LIVE TRADING" : "DATA FEED ONLY";
   string stateLabel = g_isConnected ? "ONLINE" : "OFFLINE";
   string text = "=== TRADINGICEBERG MT5 BRIDGE EA v1.2.0 ===\n"
               + "Status:   " + stateLabel + " (" + g_lastStatusMsg + ")\n"
               + "Bridge:   " + g_bridgeBase + "\n"
               + "Mode:     " + modeLabel + " | MaxLot: " + DoubleToString(InpMaxLotSize, 2) + "\n"
               + "Account:  #" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
               + " (" + AccountInfoString(ACCOUNT_SERVER) + " · UTC" + (g_serverOffsetSec >= 0 ? "+" : "") + DoubleToString((double)g_serverOffsetSec / 3600.0, 1) + ")\n"
               + "Equity:   " + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2)
               + " " + AccountInfoString(ACCOUNT_CURRENCY)
               + " | Positions: " + IntegerToString(PositionsTotal()) + "\n"
               + "Symbols:  " + IntegerToString(ArraySize(g_watchList))
               + " | Heartbeats: " + IntegerToString(g_heartbeatCount)
               + " | Cmds: " + IntegerToString(g_commandsRun) + "\n"
               + "Last Cmd: " + g_lastCommandLog;
   Comment(text);
}

//+------------------------------------------------------------------+
//| Main sync loop (heartbeat + inline command dispatch)             |
//+------------------------------------------------------------------+
void SyncWithBridge()
{
   if(g_inSync) return;
   g_inSync = true;

   string body = BuildHeartbeatPayload();
   string resp = "";
   if(HttpPostJson("/ea/heartbeat", body, resp, 4500))
   {
      g_isConnected = true;
      g_heartbeatCount++;
      g_lastSuccessMs = GetTickCount64();
      g_lastStatusMsg = "Connected (HTTP " + IntegerToString(g_lastHttpStatus) + ")";

      string requestedSyms[];
      int symCount = JsonExtractStringArray(resp, "watchSymbols", requestedSyms);
      for(int i = 0; i < symCount; i++)
         AddWatchSymbolUnique(requestedSyms[i]);

      string commands[];
      int cmdCount = JsonExtractArrayObjects(resp, "commands", commands);
      for(int i = 0; i < cmdCount; i++)
         ExecuteBridgeCommand(commands[i]);
   }
   else
   {
      g_isConnected = false;
   }

   RenderChartHud();
   g_inSync = false;
}

//+------------------------------------------------------------------+
//| MQL5 lifecycle hooks                                             |
//+------------------------------------------------------------------+
int OnInit()
{
   g_bridgeBase = NormalizeBaseUrl(InpBridgeUrl);
   RefreshServerUtcOffsetSec();
   SeedDefaultWatchlist();
   g_trade.SetExpertMagicNumber(InpMagicNumber);
   g_trade.SetDeviationInPoints((ulong)InpDeviationPoints);

   int intervalMs = MathMax(250, MathMin(10000, InpPollIntervalMs));
   EventSetMillisecondTimer(intervalMs);
   Print("TradingIceberg MT5 Bridge EA v1.2.0 started -> ", g_bridgeBase);
   SyncWithBridge();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   if(InpShowChartHud) Comment("");
   Print("TradingIceberg MT5 Bridge EA stopped (reason=", reason, ")");
}

void OnTimer()
{
   SyncWithBridge();
}

void OnTick()
{
   // Fast sub-second tick push in Local Bridge mode only; Cloud Relay uses steady timer cadence to avoid rate limits
   if(InpPollIntervalMs >= 500) return;
   ulong nowMs = GetTickCount64();
   ulong minTickGapMs = (ulong)MathMax(250, InpPollIntervalMs / 2);
   if(!g_inSync && nowMs - g_lastTickPushMs >= minTickGapMs)
   {
      g_lastTickPushMs = nowMs;
      SyncWithBridge();
   }
}
//+------------------------------------------------------------------+
