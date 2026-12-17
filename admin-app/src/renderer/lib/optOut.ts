// "Don't count my visits" (Account): the page of the public site that switches the counter off in the browser it is
// opened in. The address is fixed here and opened in the system browser through the main process's allow-list
// (https and the site's own host only, after a click): the app never opens an address built from data.
export const OPT_OUT_URL = 'https://mayobebros.com/privacy-policy/#stats-off';
export const OPT_OUT_LINE = 'Do this once in every browser you use to read the site.';
export const OPT_OUT_LABEL = "Don't count my visits";
