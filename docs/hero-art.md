# Hero pictures for the company, legal and trust pages

The pictures in `assets/img/heroes/*.webp` (About, Contact, Work with us, the author page, Search and the seven policy pages) are drawn in
code from the brand colours by `scripts/tools/hero-art.html`. There are no photographs and nothing is copied from anywhere.

- See one: open `scripts/tools/hero-art.html?scene=privacy-policy` in a browser (`?scene=list` shows the names).
- Change the look or the little icons: edit the `SCENES` table at the top of that file (big icon, two accent colours, five small card icons).
- Re-make the files: screenshot each scene at 1920x1080 (for example with Playwright) and convert with
  `cwebp -q 84 -m 6 -sharp_yuv scene.png -o assets/img/heroes/<scene>.webp`. Each file is about 45 KB.
- Which page uses which picture: `pageHeroes` in `site.config.json` (key = page slug, `author/<slug>` for author pages, `search`).
  A page without an entry gets a photo from the post pictures instead.

## Page heroes redrawn (2026-11-29)

The pictures in `assets/img/heroes/*.webp` for the company, legal, trust and listing pages (About, Contact, Work with us, the author pages, Search, Sitemap, RSS, the seven policy pages, AI Use Terms, All posts, Popular, Categories, Tags, Labels) are drawn in code by `scripts/tools/hero-pag-art.html` (since 2026-11-29; the older glowing-icon pictures came from `scripts/tools/hero-art.html`, which now only draws the two post covers). There are no photographs and nothing is copied from anywhere.

- See one: open `scripts/tools/hero-pag-art.html?scene=privacy-policy` in a browser (`?scene=list` shows the 21 names).
- Layout rule (why the pictures look the way they do): every page hero centres its title and one line over the middle of the picture (x 470 to 1450, y 380 to 720 of the 1920 x 1080), so the big shapes live in the left and right quarters and in the top and bottom bands, and the middle stays dark. A phone shows only the middle 600 px column (x 660 to 1260), so each scene keeps one small piece of its idea at the top or the bottom of that column. A desktop shows about y 120 to 960. The three listing pages (`categories`, `topics`, `labels`) use the darker `.hero-listing.hero-art` overlay: keep their objects in the upper two thirds.
- Every scene has its own composition, colours and objects on purpose: a test with a 16 x 16 difference hash gave a smallest distance of 51 (of 256) between any two of the 21 pictures (it was 7 before). Keep it that way when you add a page: a new page gets a new scene, not a recolour.
- Re-make one or all (headless Chromium, 1920 x 1080, then cwebp):
  `chrome --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 --window-size=1920,1080 --virtual-time-budget=4000 --screenshot=out.png "file:///.../scripts/tools/hero-pag-art.html?scene=privacy-policy"`
  `cwebp -q 82 -m 6 -sharp_yuv out.png -o assets/img/heroes/privacy-policy.webp` (33 to 121 KB each; `all-posts` is the biggest because of its many small cards).
- Which page uses which picture: `pageHeroes` in `site.config.json` (key = page slug; `author/<slug>` for author pages; `search`, `sitemap`, `rss`, `authors`, `all-posts` (/post/), `popular`, `categories` (/category/), `topics` (the /tag/ index), `labels` (the /label/ index; needs `heroFor('labels')` in `labelsIndex()`, see render.mjs). A page without an entry gets a photo from the post pictures instead.
- Check a new picture the way these were checked: simulate the real hero (centred white title and line over the scrim, 1440 x 742 desktop, 1366 x 610 laptop, 390 x 777 and 360 x 573 phones), measure the contrast of every line of text over the real pixels (all above 5:1, most above 12:1), look at it, and run a dHash distance against the others.

