# deep-descent-link redirect Worker

This Cloudflare Worker gives the game a short link on the same domain as TIT-TAR:

- Short link: https://deep-descent.dcminer80.dpdns.org
- Opens: https://deep-descent-x0e4wn.freebuff.site/

The Worker sends a temporary redirect (HTTP 302) and keeps the path and query string. For example, `https://deep-descent.dcminer80.dpdns.org/s/CODE` opens `https://deep-descent-x0e4wn.freebuff.site/s/CODE`. The game still runs on Freebuff Sites. TIT-TAR keeps the root domain `dcminer80.dpdns.org`; this Worker does not change it.

## Files

- `index.js`: the Worker. `TARGET` is the address the short link opens.
- `wrangler.toml`: the Worker name (`deep-descent-link`) and the custom domain `deep-descent.dcminer80.dpdns.org`.

## Change the address or the link

1. Edit `TARGET` in `index.js`, or edit the route pattern in `wrangler.toml`.
2. Log in to Cloudflare if needed: `npx wrangler login`.
3. Deploy from the repo root:

   ```sh
   npx wrangler deploy -c cloudflare-redirect/wrangler.toml
   ```

   Use the Cloudflare account that holds `dcminer80.dpdns.org`. If your login has more than one account, set `CLOUDFLARE_ACCOUNT_ID` to that account ID for the command.

4. Test the link:

   ```sh
   curl -I https://deep-descent.dcminer80.dpdns.org/
   ```

   The output must show `302 Found` and `Location: <new address>`. For a path check, run `curl -I https://deep-descent.dcminer80.dpdns.org/s/CODE` and look for `Location: https://deep-descent-x0e4wn.freebuff.site/s/CODE`.

This folder is separate from the game build and `freebuff-site.json`. Deploy it only when the short link needs a change.
