// Bindings that `wrangler types` cannot see because they are optional.
interface PlaylogOptionalEnv {
  /** Optional secret: lets the daily roll-up read Analytics Engine (see wrangler.jsonc). */
  ANALYTICS_API_TOKEN?: string;
}

interface Env extends PlaylogOptionalEnv {}

declare namespace Cloudflare {
  interface Env extends PlaylogOptionalEnv {}
}
