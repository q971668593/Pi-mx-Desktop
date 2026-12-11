/**
 * 给 utilityProcess.fork 出去的 Node 子进程注入代理环境变量。
 *
 * 背景：pi SDK 的远端目录刷新（pi.dev/api/models）用的是裸 Node fetch，
 * 既不走系统代理也不走 Electron net.fetch。在 pi.dev 直连不稳/被掐断的网络里，
 * 目录刷新会静默失败，用户看到的就是「拉到的模型不是最新的」。
 * Node ≥ 22.21 / 24.5 起支持 NODE_USE_ENV_PROXY=1 + HTTP(S)_PROXY 环境代理（undici 原生），
 * 打包/运行环境要求 Node 24，因此只要把环境变量传进去就能让 SDK 的 fetch 走代理。
 *
 * 代理来源：优先复用用户自己设置的 HTTPS_PROXY/HTTP_PROXY 环境变量；
 * 否则用 Electron session.resolveProxy 探测系统代理（支持 PAC/Clash Verge 这类
 * 系统级代理设置），解析出 PROXY host:port 后转成 http://host:port 注入。
 */
import { session } from 'electron'

type ProxyState =
  | { kind: 'pending' }
  | { kind: 'direct' }
  | { kind: 'proxy'; url: string }

let state: ProxyState = { kind: 'pending' }

function normalizeProxyUrl(hostPort: string): string | null {
  const trimmed = hostPort.trim()
  if (!trimmed) return null
  // 已经是完整 URL 的不动（用户环境变量里常见 http://127.0.0.1:7890）
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^socks5h?:\/\//i.test(trimmed)) return null // undici 环境代理不支持 socks，别注一个跑不通的
  return `http://${trimmed}`
}

/** 惰性启动系统代理解析（app ready 后调用一次即可，fork 前 state 未就绪时退回用户环境变量）。 */
export function initProxyEnvResolution(): void {
  if (state.kind !== 'pending') return
  // resolveProxy 必须在 app ready 之后；这里用 then 链容错，失败就保持 direct。
  void session.defaultSession
    .resolveProxy('https://pi.dev')
    .then((result) => {
      // 结果形如 "PROXY 127.0.0.1:7897; DIRECT" / "DIRECT" / "SOCKS5 127.0.0.1:1080"
      const first = result.split(';')[0]?.trim() ?? ''
      if (first.startsWith('PROXY ')) {
        const url = normalizeProxyUrl(first.slice('PROXY '.length))
        state = url ? { kind: 'proxy', url } : { kind: 'direct' }
      } else {
        // SOCKS/DIRECT：SOCKS 无法被 undici 环境代理消费，等同直连
        state = { kind: 'direct' }
      }
      console.log(`[proxy-env] resolved: ${state.kind === 'proxy' ? state.url : state.kind}`)
    })
    .catch((error) => {
      console.warn('[proxy-env] resolveProxy failed, falling back to direct:', error)
      state = { kind: 'direct' }
    })
}

/**
 * fork 子进程时的环境变量：默认沿用 process.env，叠加代理变量。
 * 用户显式设过 HTTPS_PROXY/HTTP_PROXY 的尊重用户，不覆盖。
 */
export function envForForkedNodeProcess(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const userHttp = env.HTTP_PROXY?.trim() || env.http_proxy?.trim()
  const userHttps = env.HTTPS_PROXY?.trim() || env.https_proxy?.trim()
  if (userHttp || userHttps) {
    // 用户自己已配：只需打开 Node 的环境代理开关
    env.NODE_USE_ENV_PROXY = '1'
    return env
  }
  if (state.kind === 'proxy') {
    env.NODE_USE_ENV_PROXY = '1'
    env.HTTP_PROXY = state.url
    env.HTTPS_PROXY = state.url
    // 本地地址绝不能走代理（magpie 这类本地 provider、本地服务）
    const bypass = 'localhost,127.0.0.1,::1'
    env.NO_PROXY = env.NO_PROXY ? `${env.NO_PROXY},${bypass}` : bypass
  }
  return env
}
