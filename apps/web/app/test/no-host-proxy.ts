import { setGlobalProxyFromEnv } from 'node:http'

// A proxy inherited from the host (NODE_USE_ENV_PROXY) tunnels every request
// through one loopback socket, so MSW sees neither the real host nor the
// request. Unit tests own their network: bypass that proxy for every host.
setGlobalProxyFromEnv({ ...process.env, NO_PROXY: '*', no_proxy: '*' })
