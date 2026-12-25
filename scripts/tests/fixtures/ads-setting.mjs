// A setting for the ads manager's tests with every switch on and something in every place.
import { adsDefaults, PAGE_KINDS } from '../../lib/ads-config.mjs';

export const KEY = '0123456789abcdef0123456789abcdef';
export const HOST = 'www.highperformanceformat.com';
// the older documented address (//HOST/KEY/invoke.js); `path` can also be the newer "22/KEY"
export const AB = (w = 300, h = 250, host = HOST, path = `${KEY}/invoke.js`) => ({ network: 'adsterra', format: 'banner', key: KEY, host, path, width: w, height: h });
export const AN = { network: 'adsterra', format: 'native', key: KEY, host: 'native.example.com', path: `${KEY}/invoke.js` };
export const CB = (w = 300, h = 250) => ({ network: 'adcash', format: 'banner', zone: '1234567', width: w, height: h });
export const POP = { network: 'adsterra', format: 'popunder', host: 'pop.example.com', path: `ab/cd/ef/${KEY}.js` };
export const BAR = { network: 'adsterra', format: 'socialbar', host: 'bar.example.com', path: `ab/cd/ef/${KEY}.js` };
// another platform's ad and its page-wide tag (made-up addresses)
export const OTHER = (w = 300, h = 250, name = 'ExoClick') => ({ network: 'other', format: 'banner', name, width: w, height: h, parts: [
  { el: 'script', src: 'https://a.example.net/ad-provider.js', attrs: { async: '' } },
  { el: 'ins', attrs: { class: 'eas6a97888e2', 'data-zoneid': '5000000' } },
  { el: 'push', list: 'AdProvider', value: { serve: {} } },
] });
export const OTHER_PAGE = { network: 'other', format: 'page', name: 'Monetag', parts: [{ el: 'script', src: 'https://b.example.net/tag.min.js', attrs: { 'data-zone': '9999999' } }] };
export const TAG = { network: 'adcash', format: 'autotag', zone: 'abc1defg23' };
// the video adverts' VAST tag (Adcash in-stream: https://youradexchange.com/video/select.php?r=<zone>)
// (the owner's real zones: 12594734 on Mayobe Bros, 12594738 on Wildlife Universe; Adsterra has no VAST adverts)
export const VAST = { network: 'adcash', format: 'vast', zone: '12594734' };

// The owner's real tags, exactly as the two dashboards hand them out (public page tags).
export const REAL = {
  banner: `<script>
  atOptions = {
    'key' : '47d45d18625ad46ec8c6be073f68eeb2',
    'format' : 'iframe',
    'height' : 50,
    'width' : 320,
    'params' : {}
  };
</script>
<script data-cfasync="false" src="https://bauval.org/22/47d45d18625ad46ec8c6be073f68eeb2"></script>`,
  bannerOf: (key, w, h) => `<script>\n  atOptions = {\n    'key' : '${key}',\n    'format' : 'iframe',\n    'height' : ${h},\n    'width' : ${w},\n    'params' : {}\n  };\n</script>\n<script data-cfasync="false" src="https://bauval.org/22/${key}"></script>`,
  others: [['d4eff03597eb2e4279de5f2886ee53be', 728, 90], ['74cc6eb38da2e302f655d61ae1b2ce10', 300, 250], ['271d3414ae1f5debc2d8acc348c22534', 160, 600]],
  native: `<script async fetchpriority="high" data-cfasync="false" src="https://bauval.org/21/08f27b7926eb9d15b3bbf7f10b8051c3"></script>
<div id="container-08f27b7926eb9d15b3bbf7f10b8051c3"></div>`,
  socialBar: '<script data-cfasync="false" src="https://bauval.org/14/ece6a49dfc1438335764d75a9b67c3e1"></script>',
  popunder: '<script data-cfasync="false" src="https://abscloud.org/1/43145ed464cbf26e18acc56c40cd5238"></script>',
  popunderOther: '<script data-cfasync="false" src="https://abscloud.org/1/2d649846ebbdf63c0097c69ef85a805b"></script>',
  adcashBanner: `<div>
    <script type="text/javascript">
        aclib.runBanner({
            zoneId: '12594038',
        });
    </script>
</div>`,
  adcashAutoTag: `<script type="text/javascript">
    aclib.runAutoTag({
        zoneId: 'a0wqptuneg',
    });
</script>`,
  adcashLib: '<script id="aclib" type="text/javascript" src="//acscdn.com/script/aclib.js"></script>',
};

// every switch on and something in every place, each chosen by hand, and as many in the text as there can be
export function fullSetting() {
  const d = adsDefaults();
  d.on = true;
  d.layout = 'manual';
  d.amount = 'more';
  d.side = { phone: [], desktop: ['top', 'end'] };
  for (const k of PAGE_KINDS) d.pages[k] = true;
  d.units.postTop = { phone: AB(320, 50), desktop: AB(728, 90) };
  d.units.postText = { phone: AB(300, 250), desktop: CB(300, 250) };
  d.units.postEnd = { phone: AN, desktop: AN };
  d.units.sideTop = { phone: null, desktop: AB(160, 600) };
  d.units.sideEnd = { phone: null, desktop: AB(300, 250) };
  d.units.homeTop = { phone: AB(320, 50), desktop: AB(728, 90) };
  d.units.homeMid = { phone: AB(300, 250), desktop: AB(728, 90) };
  d.units.listTop = { phone: AB(320, 50), desktop: AB(728, 90) };
  d.units.listEnd = { phone: CB(300, 250), desktop: AB(728, 90) };
  d.units.pageEnd = { phone: AB(300, 250), desktop: AB(300, 250) };
  d.units.papersTop = { phone: AB(320, 50), desktop: AB(728, 90) };
  d.units.papersEnd = { phone: AB(300, 250), desktop: AB(300, 250) };
  d.units.legalEnd = { phone: AB(300, 250), desktop: AB(300, 250) };
  d.auto = { socialBar: { on: true, tag: BAR }, popunder: { on: true, tag: POP }, autotag: { on: true, tag: TAG }, other: { on: false, tag: null } };
  d.video = { ...d.video, on: true, tag: VAST };
  return d;
}
