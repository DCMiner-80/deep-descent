// Short link for the game: https://deep-descent.dcminer80.dpdns.org
// Change TARGET below when the game moves to a new address, then deploy again
// (see README.md in this folder).
const TARGET = 'https://deep-descent-x0e4wn.freebuff.site/';

export default {
  fetch() {
    return new Response(null, {
      status: 302,
      headers: { Location: TARGET, 'Cache-Control': 'no-store' },
    });
  },
};
