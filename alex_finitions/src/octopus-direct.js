'use strict';

const REST = 'https://service.inaras.be/octopus-rest-api/v1';
const SYNC = 'https://service.inaras.be/octopus-filesync-api/v1';
const DAY = 24 * 60 * 60 * 1000;

async function request(fetchImpl, url, options = {}) {
  const { headers, ...rest } = options;
  return fetchImpl(url, {
    redirect: 'error', signal: AbortSignal.timeout(7000), ...rest,
    headers: { Accept: 'application/json', ...headers },
  });
}

async function probeOctopus({ fetchImpl, clientId, user, password, now }) {
  const auth = await request(fetchImpl, REST + '/authentication', {
    method: 'POST',
    headers: { softwareHouseUuid: clientId, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  if ([401, 403].includes(auth.status)) return { status: 'direct-rejected' };
  if (!auth.ok) return { status: 'direct-unavailable' };
  const { token } = await auth.json();
  if (typeof token !== 'string' || !token) return { status: 'direct-unavailable' };
  const dossierResponse = await request(fetchImpl, REST + '/dossiers', { headers: { Token: token } });
  if (!dossierResponse.ok) return { status: 'direct-dossiers-denied' };
  const dossiers = await dossierResponse.json();
  if (!Array.isArray(dossiers)) return { status: 'direct-unavailable' };
  const dossierCount = dossiers.length;
  if (dossierCount !== 1) return { status: 'direct-no-selection', dossierCount };

  const dossier = dossiers[0]?.dossierKey?.id;
  if (!Number.isSafeInteger(dossier) || dossier <= 0) return { status: 'direct-unavailable' };
  const dossierQuery = new URLSearchParams({ dossierId: String(dossier) });
  // This POST only gets a temporary access token; it does not change the accounting dossier.
  const connection = await request(fetchImpl, SYNC + '/authentication/connect?' + dossierQuery, {
    method: 'POST', headers: { Token: token },
  });
  if (!connection.ok) return { status: 'direct-peppol-denied' };
  const authResult = await connection.json();
  const dossierToken = authResult.Dossiertoken ?? authResult.dossierToken;
  if (typeof dossierToken !== 'string' || !dossierToken) return { status: 'direct-peppol-denied' };
  const since = new Date(now() - 30 * DAY).toISOString().slice(0, 10);
  const recent = new URLSearchParams({ modifiedTimeStamp: since + ' 00:00:00' });
  const peppol = await request(fetchImpl, SYNC + '/dossiers/' + dossier + '/peppolfiles?' + recent, {
    headers: { dossierToken },
  });
  if (!peppol.ok) return { status: 'direct-peppol-denied' };
  const files = await peppol.json();
  if (!Array.isArray(files)) return { status: 'direct-peppol-denied' };
  return { status: 'direct-verified', fileCount: files.length, since };
}

module.exports = { probeOctopus };
