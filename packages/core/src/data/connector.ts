import type { AbstractPowerSyncDatabase, PowerSyncBackendConnector, PowerSyncCredentials } from '@powersync/common';
import { Api, ApiError } from './api';

/**
 * Connects the local database to the server (same shape as SamalaCare's):
 * - fetchCredentials: a short sync token from the .NET API (POST /api/auth/token)
 * - uploadData: sends changes made on this device, in order, to the .NET API (POST /api/sync/upload)
 *
 * While there's no internet both simply fail, and PowerSync tries again by itself later.
 * Nothing is lost meanwhile: changes wait in the local upload queue.
 */
export class PlanAheadConnector implements PowerSyncBackendConnector {
  constructor(private api: Api, private onSignedOut: () => void) {}

  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    try {
      const t = await this.api.syncToken();
      // Empty or relative means "the same address as the API" (Caddy passes PowerSync's paths on).
      const endpoint = /^https?:\/\//.test(t.powersync_url) ? t.powersync_url : this.api.url(t.powersync_url || '');
      return { endpoint, token: t.token, expiresAt: new Date(t.expires_at) };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) this.onSignedOut();
      throw e;
    }
  }

  async uploadData(db: AbstractPowerSyncDatabase): Promise<void> {
    for (;;) {
      const tx = await db.getNextCrudTransaction();
      if (!tx) return;
      const batch = tx.crud.map((op) => ({ op: op.op, type: op.table, id: op.id, data: op.opData ?? {} }));
      try {
        await this.api.upload(batch);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) { this.onSignedOut(); throw e; }
        // The server refused the request itself (not one change in it): retrying the same data
        // would block every later change, so let it go. Single bad changes are kept server-side.
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          console.warn('PlanAhead: the server refused a batch of changes', e.message, batch);
        } else {
          throw e; // no internet or server down: PowerSync retries later
        }
      }
      await tx.complete();
    }
  }
}
