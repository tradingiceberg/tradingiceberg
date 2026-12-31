/**
 * Workspace Commercial Entitlement Reconciler (`enforceLicenseEntitlementsOnWorkspace`).
 *
 * Prevents paid features previewed in Simulation Mode, hydrated from an expired Lite/Pro
 * session, or synced across devices from bleeding onto live broker sessions when the user's
 * current effective license tier (or device seat lock) does not authorize them.
 */

import { useAppStore } from '../store/useAppStore';
import { enforceLicenseEntitlementsWithStore } from './licenseWorkspaceGuardCore';

export { enforceLicenseEntitlementsWithStore } from './licenseWorkspaceGuardCore';

export function enforceLicenseEntitlementsOnWorkspace(): boolean {
  return enforceLicenseEntitlementsWithStore(useAppStore.getState, useAppStore.setState);
}
