import React from 'react';
import type { ChartSettings, Instrument } from '../../../types/market';
import type {
  PlotBounds,
  OptionsLevelsData,
  RenderedOiLevels,
  RenderedGexLevels,
} from './drawingRenderTypes';

export interface ChartOptionsLevelsSvgGroupProps {
  chartSettings: ChartSettings;
  plotBounds: PlotBounds;
  optionsLevelsData: OptionsLevelsData | null;
  renderedOiLevels: RenderedOiLevels | null;
  renderedGexLevels: RenderedGexLevels | null;
  activeInstrument: Instrument | undefined;
}

export const ChartOptionsLevelsSvgGroup: React.FC<ChartOptionsLevelsSvgGroupProps> = ({
  chartSettings,
  plotBounds,
  optionsLevelsData,
  renderedOiLevels,
  renderedGexLevels,
  activeInstrument,
}) => (
  <>
            {/* Live Horizontal OI Support & Resistance Levels (Call & Put Walls) */}
            {chartSettings.showOiLevels && renderedOiLevels && (
              <g data-testid="chart-oi-levels-overlay">
                {renderedOiLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {renderedOiLevels.status === 'STALE' && (
                  <g data-testid="options-chain-stale-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 160)}
                      y={12}
                      width={320}
                      height={24}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#EAB308"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FACC15"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain is stale. Levels are hidden.
                    </text>
                  </g>
                )}

                {/* DEF-OI-02: Mismatch / Invalid Banner */}
                {renderedOiLevels.status === 'INVALID' && (
                  <g data-testid="options-chain-invalid-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#2A1215"
                      fillOpacity={0.92}
                      stroke="#EF4444"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FCA5A5"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {renderedOiLevels.statusReason || 'Options chain data mismatch rejected.'}
                    </text>
                  </g>
                )}

                {/* Delayed OI Status Badge */}
                {(optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED') && (
                  <g data-testid="options-chain-delayed-badge">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 150)}
                      y={12}
                      width={300}
                      height={22}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#F59E0B"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={23}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FBBF24"
                      fontSize={10.5}
                      fontWeight={600}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {`${optionsLevelsData?.provider || 'COINDCX'} · OI DELAYED (${optionsLevelsData?.oiDelayHours || 8}H) · GEX MODELLED`}
                    </text>
                  </g>
                )}

                {/* 1. OI Resistance (Call Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.callWall.visible && renderedOiLevels.callWall.y !== null && (
                  <g data-testid="chart-oi-resistance-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.callWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.callWall.y}
                      stroke="#F23645"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI RESISTANCE${delayTag}: $${Number(renderedOiLevels.callWall.strike || 0).toLocaleString()} (${Number(renderedOiLevels.callWall.oi || 0).toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.callWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1A1318"
                            fillOpacity={0.94}
                            stroke="#F23645"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F23645"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. OI Support (Put Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.putWall.visible && renderedOiLevels.putWall.y !== null && (
                  <g data-testid="chart-oi-support-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.putWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.putWall.y}
                      stroke="#089981"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI SUPPORT${delayTag}: $${Number(renderedOiLevels.putWall.strike || 0).toLocaleString()} (${Number(renderedOiLevels.putWall.oi || 0).toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.putWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#101B1A"
                            fillOpacity={0.94}
                            stroke="#089981"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#089981"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Max Pain Level */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.maxPain.visible && renderedOiLevels.maxPain.y !== null && (
                  <g data-testid="chart-oi-maxpain-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.maxPain.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.maxPain.y}
                      stroke="#F59E0B"
                      strokeWidth={1.2}
                      strokeDasharray="4 4"
                      strokeOpacity={0.75}
                    />
                    {(() => {
                      const label = `MAX PAIN: $${renderedOiLevels.maxPain.strike.toLocaleString()}`;
                      const badgeW = Math.max(100, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.maxPain.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 10}
                            width={badgeW}
                            height={20}
                            rx={4}
                            fill="#1B1A14"
                            fillOpacity={0.92}
                            stroke="#F59E0B"
                            strokeWidth={1.2}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F59E0B"
                            fontSize={10}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
                {/* 4. Live ±1 SD Expected Move Shaded Zone */}
                {renderedOiLevels.status !== 'UNAVAILABLE' &&
                  renderedOiLevels.status !== 'STALE' &&
                  renderedOiLevels.status !== 'INVALID' &&
                  renderedOiLevels.expectedMove?.visible &&
                  renderedOiLevels.expectedMove.upperY !== null &&
                  renderedOiLevels.expectedMove.lowerY !== null &&
                  renderedOiLevels.expectedMove.lowerY > renderedOiLevels.expectedMove.upperY && (
                    <g data-testid="chart-oi-expected-move-band" pointerEvents="none">
                      <rect
                        x={0}
                        y={renderedOiLevels.expectedMove.upperY}
                        width={plotBounds.width || 2000}
                        height={renderedOiLevels.expectedMove.lowerY - renderedOiLevels.expectedMove.upperY}
                        fill="#38BDF8"
                        fillOpacity={0.045}
                      />
                    </g>
                  )}
              </g>
            )}
            {/* Live Horizontal GEX Levels (Gamma Flip, Call Gamma Wall, Put Gamma Wall) */}
            {chartSettings.showGexLevels && renderedGexLevels && (
              <g data-testid="chart-gex-levels-overlay">
                {!chartSettings.showOiLevels && renderedGexLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {/* 1. Zero Gamma Flip Level */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.gammaFlip.visible && renderedGexLevels.gammaFlip.y !== null && (
                  <g data-testid="chart-gex-gamma-flip-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedGexLevels.gammaFlip.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.gammaFlip.y}
                      stroke="#00E5FF"
                      strokeWidth={2}
                      strokeDasharray="8 4"
                      strokeOpacity={0.92}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `ESTIMATED GAMMA FLIP: ${gexCur}${renderedGexLevels.gammaFlip.strike.toLocaleString()} (Zero GEX)`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.gammaFlip.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#0A1D24"
                            fillOpacity={0.95}
                            stroke="#00E5FF"
                            strokeWidth={1.4}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#00E5FF"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. Call Gamma Wall (+GEX Ceiling) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.callGammaWall.visible && renderedGexLevels.callGammaWall.y !== null && (
                  <g data-testid="chart-gex-call-wall-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedGexLevels.callGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.callGammaWall.y}
                      stroke="#A855F7"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `+GEX CALL WALL (MODELLED): ${gexCur}${renderedGexLevels.callGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.callGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1E1229"
                            fillOpacity={0.95}
                            stroke="#A855F7"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#C084FC"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Put Gamma Wall (-GEX Floor) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.putGammaWall.visible && renderedGexLevels.putGammaWall.y !== null && (
                  <g data-testid="chart-gex-put-wall-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedGexLevels.putGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.putGammaWall.y}
                      stroke="#EC4899"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const gexCur =
                        optionsLevelsData?.provider === 'NSE' || optionsLevelsData?.provider === 'FYERS' || activeInstrument?.dataProvider === 'NSE' || activeInstrument?.dataProvider === 'FYERS' ? '₹' : '$';
                      const label = `-GEX PUT WALL (MODELLED): ${gexCur}${renderedGexLevels.putGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.putGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#26101D"
                            fillOpacity={0.95}
                            stroke="#EC4899"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F472B6"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </g>
            )}

            {/* Compact Live OI & GEX Levels HUD Strip (always visible even on tight 1m/5m zoom when walls sit above/below viewport) */}
            {optionsLevelsData &&
              optionsLevelsData.status !== 'UNAVAILABLE' &&
              optionsLevelsData.status !== 'STALE' &&
              optionsLevelsData.status !== 'INVALID' &&
              (chartSettings.showOiLevels || chartSettings.showGexLevels) && (() => {
                const provUpper = (optionsLevelsData.provider || activeInstrument?.dataProvider || '').toUpperCase();
                const isNse =
                  provUpper === 'NSE' ||
                  provUpper === 'FYERS' ||
                  provUpper === 'DHAN' ||
                  provUpper === 'UPSTOX' ||
                  provUpper === 'BSE';
                const cur = isNse ? '₹' : '$';
                const plotW = plotBounds.width || 800;
                const rows: Array<{ testId: string; text: string; stroke: string; fill: string; textColor: string }> = [];

                if (chartSettings.showOiLevels && renderedOiLevels) {
                  const parts: string[] = [];
                  if (optionsLevelsData.callWallStrike) {
                    const mark = renderedOiLevels.callWall.visible ? '' : ' ↑';
                    parts.push(`Call Wall ${cur}${optionsLevelsData.callWallStrike.toLocaleString()}${mark}`);
                  }
                  if (optionsLevelsData.maxPainStrike) {
                    parts.push(`Max Pain ${cur}${optionsLevelsData.maxPainStrike.toLocaleString()}`);
                  }
                  if (optionsLevelsData.putWallStrike) {
                    const mark = renderedOiLevels.putWall.visible ? '' : ' ↓';
                    parts.push(`Put Wall ${cur}${optionsLevelsData.putWallStrike.toLocaleString()}${mark}`);
                  }
                  if (optionsLevelsData.expectedMoveLower && optionsLevelsData.expectedMoveUpper) {
                    parts.push(
                      `±1SD ${cur}${Math.round(optionsLevelsData.expectedMoveLower).toLocaleString()}–${Math.round(optionsLevelsData.expectedMoveUpper).toLocaleString()}`,
                    );
                  }
                  const anyVisible =
                    renderedOiLevels.callWall.visible ||
                    renderedOiLevels.putWall.visible ||
                    renderedOiLevels.maxPain.visible;
                  if (parts.length > 0) {
                    const suffix = !anyVisible ? ' · Zoom Y-axis for lines' : '';
                    rows.push({
                      testId: 'chart-oi-hud-summary',
                      text: `OI (${optionsLevelsData.underlying}): ${parts.join(' · ')}${suffix}`,
                      stroke: '#F59E0B',
                      fill: '#141720',
                      textColor: '#FDE68A',
                    });
                  }
                }

                if (chartSettings.showGexLevels && renderedGexLevels) {
                  const parts: string[] = [];
                  if (optionsLevelsData.gammaFlipStrike) {
                    parts.push(`Flip ${cur}${optionsLevelsData.gammaFlipStrike.toLocaleString()}`);
                  }
                  if (optionsLevelsData.callGammaWallStrike) {
                    const mark = renderedGexLevels.callGammaWall.visible ? '' : ' ↑';
                    parts.push(`+GEX ${cur}${optionsLevelsData.callGammaWallStrike.toLocaleString()}${mark}`);
                  }
                  if (optionsLevelsData.putGammaWallStrike) {
                    const mark = renderedGexLevels.putGammaWall.visible ? '' : ' ↓';
                    parts.push(`-GEX ${cur}${optionsLevelsData.putGammaWallStrike.toLocaleString()}${mark}`);
                  }
                  if (Number.isFinite(optionsLevelsData.netGexUsd) && optionsLevelsData.netGexUsd !== 0) {
                    const val = optionsLevelsData.netGexUsd;
                    const sign = val >= 0 ? '+' : '-';
                    const abs = Math.abs(val);
                    const formattedNet = isNse
                      ? abs >= 1e7
                        ? `${sign}₹${(abs / 1e7).toFixed(1)}Cr`
                        : `${sign}₹${(abs / 1e5).toFixed(1)}L`
                      : abs >= 1e6
                        ? `${sign}$${(abs / 1e6).toFixed(1)}M`
                        : `${sign}$${(abs / 1e3).toFixed(0)}K`;
                    parts.push(`Net ${formattedNet} (${val >= 0 ? 'Pin' : 'Vol'})`);
                  }
                  const anyGexVisible =
                    renderedGexLevels.gammaFlip.visible ||
                    renderedGexLevels.callGammaWall.visible ||
                    renderedGexLevels.putGammaWall.visible;
                  if (parts.length > 0) {
                    const suffix = !anyGexVisible ? ' · Zoom Y-axis' : '';
                    rows.push({
                      testId: 'chart-gex-hud-summary',
                      text: `GEX (${isNse ? 'NSE' : optionsLevelsData.provider}): ${parts.join(' · ')}${suffix}`,
                      stroke: '#00E5FF',
                      fill: '#0A1922',
                      textColor: '#67E8F9',
                    });
                  }
                }

                if (rows.length === 0) return null;
                return (
                  <g data-testid="chart-options-hud-strip" pointerEvents="none">
                    {rows.map((r, idx) => {
                      const pillW = Math.min(Math.max(220, r.text.length * 6.1 + 18), Math.max(220, plotW - 24));
                      const x = Math.max(10, plotW - pillW - 14);
                      const y = 10 + idx * 25;
                      return (
                        <g key={r.testId} data-testid={r.testId}>
                          <rect
                            x={x}
                            y={y}
                            width={pillW}
                            height={21}
                            rx={4}
                            fill={r.fill}
                            fillOpacity={0.9}
                            stroke={r.stroke}
                            strokeOpacity={0.65}
                            strokeWidth={1}
                          />
                          <text
                            x={x + 9}
                            y={y + 10.5}
                            dominantBaseline="central"
                            fill={r.textColor}
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                          >
                            {r.text}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                );
              })()}
  </>
);
