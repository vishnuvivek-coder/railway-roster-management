import dns from 'dns';
import net from 'net';

const FALLBACK_DNS_SERVERS = ['1.1.1.1', '8.8.8.8'];
const DNS_CACHE_TTL_MS = 60_000;
const dnsFallbackCache = new Map<string, { addresses: string[]; expiresAt: number }>();

/**
 * Resolves hostnames using OS DNS first, transparently falling back to
 * public resolvers (Cloudflare/Google) if local ISP/router DNS refuses queries
 * (`ENOTFOUND` / `EAI_AGAIN`), while preserving hostname SNI in TLS upgrades.
 */
export function lookupWithDnsFallback(
  hostname: string,
  options: any,
  callback?: (err: any, address?: any, family?: number) => void
) {
  let opts = options;
  let cb = callback;
  if (typeof opts === 'function') {
    cb = opts;
    opts = {};
  }
  if (!cb) return;

  const returnList = (addrs: string[]) => {
    if (opts && opts.all) {
      return cb!(null, addrs.map((address) => ({ address, family: 4 })));
    }
    return cb!(null, addrs[0], 4);
  };

  dns.lookup(hostname, opts, (err: any, address: any, family?: number) => {
    if (!err) {
      return cb!(null, address, family);
    }
    if (err.code !== 'ENOTFOUND' && err.code !== 'EAI_AGAIN') {
      return cb!(err);
    }

    const cached = dnsFallbackCache.get(hostname);
    if (cached && cached.expiresAt > Date.now() && cached.addresses.length > 0) {
      return returnList(cached.addresses);
    }

    const resolver = new dns.Resolver();
    resolver.setServers(FALLBACK_DNS_SERVERS);
    resolver.resolve4(hostname, (rErr, addresses) => {
      if (rErr || !addresses || addresses.length === 0) {
        return cb!(err);
      }
      dnsFallbackCache.set(hostname, {
        addresses,
        expiresAt: Date.now() + DNS_CACHE_TTL_MS
      });
      return returnList(addresses);
    });
  });
}

/**
 * Creates a Node TCP socket for `pg` whose `.connect()` uses `lookupWithDnsFallback`
 * while letting `pg` upgrade the socket to TLS using the original hostname SNI.
 */
export function createDnsResilientPgStream() {
  const sock = new net.Socket();
  const origConnect = sock.connect.bind(sock);
  (sock as any).connect = function (portOrOpts: any, hostOrCb?: any, cb?: any) {
    if (typeof portOrOpts === 'number' || typeof portOrOpts === 'string') {
      const portNum = Number(portOrOpts);
      if (!Number.isNaN(portNum)) {
        const host = typeof hostOrCb === 'string' ? hostOrCb : undefined;
        const listener = typeof hostOrCb === 'function' ? hostOrCb : cb;
        return origConnect({ port: portNum, host, lookup: lookupWithDnsFallback as any }, listener);
      }
    }
    if (portOrOpts && typeof portOrOpts === 'object' && !Array.isArray(portOrOpts) && !portOrOpts.lookup) {
      const listener = typeof hostOrCb === 'function' ? hostOrCb : cb;
      return origConnect({ ...portOrOpts, lookup: lookupWithDnsFallback as any }, listener);
    }
    return origConnect(portOrOpts, hostOrCb, cb);
  };
  return sock;
}

export interface BuiltPgConfig {
  pgConfig: any;
  displayLabel: string;
  sslLabel: string;
}

/**
 * Builds unified `pg` Pool/Client options from DATABASE_URL / DATABASE_URL_UNPOOLED
 * or discrete PG* environment variables with consistent SSL and DNS fallback handling.
 */
export function buildPgConnectionConfig(preferUnpooled = false): BuiltPgConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const rawUrl = preferUnpooled
    ? (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)
    : (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED);
  const databaseUrl = rawUrl?.trim() || '';

  let host = process.env.PGHOST || 'localhost';
  let port = parseInt(process.env.PGPORT || '5432', 10) || 5432;
  let user = process.env.PGUSER || 'postgres';
  let password = process.env.PGPASSWORD || '';
  let database = process.env.PGDATABASE || 'railway_roster';
  let urlSslMode = '';
  let cleanConnectionString = databaseUrl;

  if (databaseUrl && /^postgres(ql)?:\/\//i.test(databaseUrl)) {
    try {
      const parsed = new URL(databaseUrl);
      host = parsed.hostname || host;
      port = parsed.port ? parseInt(parsed.port, 10) : 5432;
      user = parsed.username ? decodeURIComponent(parsed.username) : user;
      password = parsed.password ? decodeURIComponent(parsed.password) : password;
      database = parsed.pathname ? parsed.pathname.replace(/^\//, '') || database : database;
      urlSslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
      // Remove sslmode/channel_binding so the explicit `ssl` config controls TLS uniformly
      parsed.searchParams.delete('sslmode');
      parsed.searchParams.delete('channel_binding');
      cleanConnectionString = parsed.toString();
    } catch (_) {
      // Fall back to raw URL string
    }
  }

  const sslModeEnv = (process.env.PGSSLMODE || urlSslMode || '').toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  let sslConfig: any = false;
  let sslLabel = 'disabled';

  if (process.env.PGSSL_CA) {
    sslConfig = { ca: process.env.PGSSL_CA, rejectUnauthorized: true };
    sslLabel = 'Custom CA cert';
  } else if (sslModeEnv === 'disable' || (isLocalHost && !isProduction && sslModeEnv !== 'require')) {
    sslConfig = false;
    sslLabel = 'disabled';
  } else if (
    isProduction ||
    !isLocalHost ||
    sslModeEnv === 'require' ||
    sslModeEnv === 'verify-full' ||
    sslModeEnv === 'verify-ca'
  ) {
    const rejectUnauthorized = process.env.PGSSL_REJECT_UNAUTHORIZED === 'true';
    sslConfig = { rejectUnauthorized };
    sslLabel = `TLS (rejectUnauthorized: ${rejectUnauthorized})`;
  }

  const baseConfig: any = cleanConnectionString
    ? { connectionString: cleanConnectionString }
    : { host, port, user, password, database };

  return {
    pgConfig: {
      ...baseConfig,
      ssl: sslConfig,
      stream: createDnsResilientPgStream,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      keepAlive: true
    },
    displayLabel: `${host}:${port}/${database} (user '${user}')`,
    sslLabel
  };
}
