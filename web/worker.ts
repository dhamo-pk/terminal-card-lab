/**
 * Cloudflare Workers entry. Secrets and vars come from the Worker settings:
 *   STRIPE_API_KEY      secret, sandbox restricted key (wrangler secret put STRIPE_API_KEY)
 *   ACCESS_TEAM_DOMAIN  var, e.g. yourteam.cloudflareaccess.com
 *   ACCESS_AUD          var, the Access application's AUD tag
 */
import Stripe from 'stripe';
import { createHandler, type Env } from './handler.ts';
import { stripeFromKey } from '../src/stripe.ts';

const handle = createHandler({
  stripe: (env: Env) => stripeFromKey(env.STRIPE_API_KEY ?? '', { httpClient: Stripe.createFetchHttpClient() }),
});

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env);
  },
};
