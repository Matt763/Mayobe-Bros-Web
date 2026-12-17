# Post editor research and design (2026-12-16)

Research job for the Mayobe Bros admin app. Nothing was built, run or committed. Claims are tied to a link I opened; anything I could not open or confirm is marked **UNVERIFIED** and collected in section 7.

## Summary and recommendation

1. Keep CodeMirror 6 and make it a **hybrid live-preview editor**: the document stays the Markdown text, and decorations draw headings, bold, italic, links, lists, quotes, pictures, tables and the site's own blocks (`::video`, `::youtube`, `::pdf`, `:::carousel`) as they will read. The source of a line appears only where the cursor or selection is (the Obsidian Live Preview model).
2. This is the only option of the ones compared where **the saved bytes cannot be changed by the editor itself**: every edit is a text change inside CodeMirror's own change set, so unrelated text cannot move. ProseMirror family editors (TipTap, Milkdown), Lexical and BlockNote keep a node tree and regenerate Markdown on save; every source I found says the round trip is not claimed to be lossless or is lossy by design.
3. Add the Blogger/Ghost/Notion **writing furniture** on top: a fixed toolbar with a paragraph-style dropdown, a floating selection toolbar, a `/` insert menu, a block "+" and drag handle, a link popover, drag-and-drop and paste of pictures, a status bar (words, reading time, save state), find and replace, focus (typewriter) mode, and a Source toggle for the whole post.
4. Custom syntax is added as **Lezer Markdown extensions** (`MarkdownConfig`), not regexes on text, so the parser knows the blocks and the decorations, the checks and the toolbar all read one syntax tree.
5. Block-level decorations (tables, media cards, carousel, figure) must be provided from a **StateField**, because CodeMirror only lets directly provided decoration sets change vertical layout. Inline hiding of `**`, `#`, `[`, `](...)` can be a ViewPlugin over the visible ranges.
6. The new code reuses what exists: autosave, the 47 checks, the preview drawer, the publish flow and every command in `lib/toolbar.ts`. The toolbar commands stay the single place that writes syntax; the bubble toolbar, slash menu and handles call them.
7. No new dependency is required for the core (the app already has `@codemirror/lang-markdown` 6.5.3, `@codemirror/view` 6.44.2, `@codemirror/state` 6.7.6, `@codemirror/language` 6.13.1, `@lezer/highlight`). `@lezer/markdown` is already a dependency of lang-markdown; GFM tables and strikethrough come with `markdownLanguage`.
8. Biggest risks, all documented by CodeMirror users: cursor behaviour around replaced ranges (atomic ranges, edge positions, Safari/Chrome differences), mouse clicks on rendered blocks, and reveal-on-cursor flicker. They are testable and are the first thing to spike.
9. Not done on purpose: a WYSIWYG/HTML round trip, font size, colour, alignment (the site cannot render them; existing rule in `lib/toolbar.ts`).
10. Next step if approved: a one-week spike (inline hiding + heading/bold/link + one block widget + a 200 KB typing benchmark) before committing to the full plan in section 6.

---

## 1. What the best editors do (evidence)

Sources I could open are cited. Where a page did not describe something I say so.

### Blogger
- The post editor has **Compose** and **HTML** views, switched by a "< >" toggle at the upper right ([Too Clever By Half, 2020](https://too-clever-by-half.blogspot.com/2020/05/new-blogger-changes.html)).
- The tools sit in a responsive row that collapses from the right into a drop-down as the window narrows; named tools include Tables, Format as Code, anchor links, language/text direction. The special-characters tool was removed (same page).
- The editing toolbar has undo and redo buttons; the HTML view has Format HTML (tidies spaces and line returns) and search-and-replace that supports regular expressions; HTML view lacks bold/italic/quote/image buttons ([Editing quick takes, 2025](https://too-clever-by-half.blogspot.com/2025/03/editing-quick-takes.html)).
- Google's help page lists shortcuts for bold, italic, underline, remove formatting, link dialog, undo, redo, and a Preview / Save / Publish flow, and a "Read more" jump break in the composer ([Blogger help](https://support.google.com/blogger/answer/42239)).
- A reader comment says tables are painful there (same quick-takes page). Our table/carousel support is a place to be better.
- **UNVERIFIED:** exact toolbar order today, autosave wording ("Saved"), right-sidebar contents. The pages I opened do not say; the compose-mode guide I tried timed out.

### Ghost (Koenig, now on Lexical)
- Select text to get a **formatting toolbar** (formatting, links, quotes, headings); its link button or Cmd+K opens a search of published posts, pages, tags and authors. Click **+** on an empty line for the card menu; type **/** on a new line and search; **@** inserts an inline link to a post; `:` + word inserts an emoji ([Ghost: using the editor](https://ghost.org/faq/using-the-editor/)).
- Cards: `---` makes a divider; `/bookmark {url}` makes a bookmark; images can be **dragged in or pasted**; cards can be **dragged to reorder**; pasting a URL on its own line creates an embed ([Ghost cards](https://ghost.org/help/cards)).
- The editor shows which teammates are in a post (same FAQ). Koenig now lives in the Ghost monorepo on Lexical (search result for a July 2026 PR; I did not open the PR, so treat as hearsay).
- Not stated on the pages I opened: word count, autosave wording, shortcut list.

### Notion
- `/` opens the block menu (e.g. `/heading`), recently used blocks first, Esc dismisses. A **drag handle (six dots)** appears in the left margin on hover: drag to move (blue guide line shows the drop place), click for the action menu with **Turn into**. Highlighting text opens the formatting menu. Markdown shortcuts: `**bold**`, `*italic*`, `` `code` ``, `#`/`##`/`###` + space, `-` + space, `1.` + space, `>`... Esc selects the whole block ([Notion: writing and editing basics](https://www.notion.com/en-gb/help/writing-and-editing-basics)).
- Not on that page: autosave wording, the content of the selection menu.

### Obsidian Live Preview (the model for this design)
- Three views: **Reading** (syntax hidden, read-only), **Live Preview** (hides most syntax, shows formatted text inline; **syntax appears when the cursor enters the formatted content**), **Source** (all syntax, as written). Ctrl/Cmd+E switches; Live Preview is the default ([Obsidian help](https://obsidian.md/help/edit-and-read)).

### Typora, iA Writer, Bear, Craft, Google Docs
- Typora: removes the preview pane/mode switch for a live preview; **Focus mode** blurs the lines other than the current one; **Typewriter mode** keeps the active line in the middle; an outline panel jumps to sections ([typora.io](https://typora.io/)). The page did not say when syntax is revealed.
- iA Writer: Focus Mode has Sentence, Paragraph and Typewriter settings; typewriter scrolling can be on alone without dimming ([iA support, search results](https://ia.net/writer/support/editor/focus-mode/focus-mode-windows)); I did not open that page, so this is search-result level evidence.
- Bear: a "Hide Markdown" setting (Settings > General, Format > Auto Hide Markdown); users report friction on iOS ([Bear community, search results](https://community.bear.app/t/show-hide-markdown/49)); not opened.
- Craft: `/` opens a searchable menu whose content depends on the context (selected block, table, link) ([Craft help, search result](https://support.craft.do/en/write-and-edit/formatting/slash-menu)); not opened.
- Google Docs shortcuts worth matching: headings **Ctrl+Alt+1..6**, normal text **Ctrl+Alt+0**, link **Ctrl+K**, numbered list **Ctrl+Shift+7**, bulleted **Ctrl+Shift+8**, checklist **Ctrl+Shift+9**, find **Ctrl+F**, undo **Ctrl+Z**; no quote shortcut ([Docs shortcuts](https://support.google.com/docs/answer/179738)). Our `lib/toolbar.ts` already uses Ctrl+Alt+0/2/3 and Ctrl+Shift+7/8, but binds Ctrl+Shift+9 to Quote; keep it (Docs uses it for checklist, which this site has no use for) and say so in the help.
- Medium and Substack: the floating selection toolbar is the Medium pattern ([third-party guide, search result](https://dev.to/eddyter/floating-toolbar-a-complete-guide-for-modern-rich-text-editors-1ado)). **UNVERIFIED:** Medium's help page returned 403; nothing found for Substack's menu. I do not rely on either.
- Not verified for any product here: Craft/Bear/iA toolbar layouts, Docs' word-count placement, Notion/Ghost autosave wording. The wording below ("Saved", "Saving...", "Offline, will retry") is my design, not a quote.

### Cross-product patterns (what is common to everything above)
1. Select text -> small floating toolbar; also a fixed toolbar or none.
2. `/` (and often `+`) -> searchable insert menu, filtered as you type, Esc closes.
3. Left-margin handle on hover for move / turn into / delete.
4. Markdown typed shortcuts convert as you type (Notion, Ghost, Craft).
5. Pictures: drag in, paste, drag to reorder.
6. Link popover/search on Ctrl/Cmd+K.
7. Syntax hidden except at the cursor (Obsidian) or fully hidden (Typora) with a source toggle.
8. Focus and typewriter modes are separate from the main chrome.

---

## 2. Technical options

### (a) CodeMirror 6 hybrid live preview
How it works:
- Lezer builds a syntax tree of the Markdown; decorations hide or restyle marks and replace regions with widgets. A proposal for an Obsidian-style editor describes hiding syntax with `Decoration.replace({})` **only when the cursor or selection is outside the node** ([openidea #9867](https://github.com/l0ng-ai/openidea/issues/9867)).
- `codemirror-rich-markdoc` (MIT) does this: standard elements are styled and their marks hidden with a CSS class; tables, blockquotes and Markdoc tags are replaced by a **block widget** that disappears when the cursor enters the block. Its own README lists the pitfalls: no proper image syntax, `[foo]` wrongly rendered as a link, up/down arrow into a rendered block sometimes lands at the opposite end, replaced regions fully recomputed on every operation, clicks in a rendered block can put the cursor in the wrong place, nested tags break ([README](https://github.com/segphault/codemirror-rich-markdoc)). It has 3 commits and 123 stars: **a reference, not a dependency.**
- `@retronav/ixora` (Apache-2.0): extension pack with heading sizes, hidden marks, link detection, frontmatter; "under heavy development"; primary repo is on Codeberg ([README mirror](https://github.com/retronav/ixora)). Not opened further; do not depend on it.
- CodeMirror rules that shape the design ([guide](https://codemirror.net/docs/guide/), [decoration example](https://codemirror.net/examples/decoration/)): "Only directly provided decoration sets may influence the vertical block structure of the editor, but only indirectly provided ones can read the editor's viewport." So **block widgets, line breaks and anything that changes height come from a StateField**; per-viewport inline marks can come from a ViewPlugin. "CodeMirror doesn't render the entire document, when that document is big" (it renders the visible part plus a margin), which is why a 200 KB post stays cheap if decorations are restricted to the viewport.
- `Decoration.replace`: "replaces the given range with a widget, or simply hides it"; `block` defaults to false; block-level decorations "should not have vertical margins" ([reference](https://codemirror.net/docs/ref/), read from the Decoration section).
- Custom syntax: lang-markdown takes an `extensions` option (Lezer Markdown parser extensions) and exports `markdownLanguage` = "GFM plus subscript, superscript, and emoji" ([lang-markdown README](https://github.com/codemirror/lang-markdown)). I could not open Lezer's `MarkdownConfig` page, so the exact API (`defineNodes`, `parseBlock`, `parseInline`) is from my knowledge of the library and must be confirmed in the spike.

Known pitfalls (CodeMirror forum threads, found by search; I did not open each thread and the threads are older, so retest on 6.44):
- A replace decoration does not stop arrow keys stepping through hidden characters; `atomicRanges` helps, but a position just before/after the range can remain and may double-step ([thread](https://discuss.codemirror.net/t/moving-of-cursor-with-different-size-mark-decoration-and-replace-decoration-issues/4198), [thread](https://discuss.codemirror.net/t/navigating-through-replace-decoration/3754)).
- Moving over a replaced range of N characters can take N key presses without atomic ranges.
- Adding/removing the replace decoration as the cursor enters a line can push the cursor ahead by two positions (reveal-on-cursor flicker).
- Cursor drawn on the wrong side of a widget differs in Chrome and Safari ([thread](https://discuss.codemirror.net/t/inconsistent-cursor-position-for-a-widget-created-by-decoration-replace-in-chrome-and-safari/3239)). The app is Electron (Chromium only), so Safari does not matter for this app.
- Clicking a replaced region does not reveal its source the way arrow keys do; a click handler has to move the selection ([thread](https://discuss.codemirror.net/t/set-cursor-when-clicking-on-decoration-replace/2784)).
- A widget cannot move between `replace` and a block widget without being rebuilt ([thread](https://discuss.codemirror.net/t/widget-reuse-between-decoration-replace-and-decoration-widget/6504)); choose one kind per block.
- IME, composition, drag selection and screen-reader reading of hidden text were **not** covered by anything I opened: **UNVERIFIED**, test in the spike (composition: hide nothing on the line being composed; Electron on Linux only is available here).
- Drop and paste of files: use `EditorView.domEventHandlers({ paste, drop })`, call `preventDefault`, handle `dropCursor()` interplay; the forum confirms the registration pattern but I found no worked example of reading `dataTransfer.files` ([thread](https://discuss.codemirror.net/t/how-to-handle-drag-n-drop-or-paste-events/2865)); the API is standard DOM and needs a test.

### (b) ProseMirror family with a Markdown serializer
- **TipTap Markdown** extension: parses Markdown to JSON and exports Markdown; custom tokenizers and `createBlockMarkdownSpec` exist; tagged **Beta**, "early release... subject to change"; limitations: comments not supported, one child per table cell; no lossless claim; parser is MarkedJS ([docs](https://tiptap.dev/docs/editor/markdown)). A 2026 issue reports escaping in `@tiptap/markdown` 3.32.0 that **changes the output on every round trip** ([issue #8519](https://github.com/ueberdosis/tiptap/issues/8519), read as a search-result summary only).
- **prosemirror-markdown**: CommonMark "without inline HTML", extended by markdown-it token specs, no round-trip claim, and **the repository is archived and moved** to code.haverbeke.berlin ([README](https://github.com/ProseMirror/prosemirror-markdown)). Maintenance risk for the thing TipTap/Milkdown sit on is not assessed beyond this notice.
- **Milkdown** (MIT, ProseMirror + remark): one developer spike found it the only candidate parsing GFM footnotes, and **0 of 9 round trips out of the box**, 9/9 with a source-preservation wrapper they wrote ([spike issue](https://github.com/domesticmouse/antigravity-sdk-exploration/issues/2), search-result summary, one developer, not a benchmark). I could not get architecture details from Milkdown's docs page.
- **Lexical** (`@lexical/markdown`): import/export with Element / Text-format / Text-match transformers; custom transformers are possible but the object shape is undocumented on the page; export escapes characters only where needed, may encode a character as a numeric reference so markers still work, may alter bare URLs; "some edge cases render differently across readers" ([docs](https://lexical.dev/docs/packages/lexical-markdown)). Those are **deliberate changes to the text on export**, which we cannot accept for published posts.
- **BlockNote**: Markdown import/export is lossy by design per the same spike write-up (secondhand). Storage is block JSON, so the source of truth would have to change.
- The general effect, stated in the spike material and visible in the Lexical page: a node tree regenerates Markdown on save, and can rewrite lines the author never touched (list markers, table padding, escapes, `*` vs `_`). With a 99-post static site read by a security sanitiser, that is a failure mode we must not have.
- CSP, bundle size, a11y of contenteditable under Svelte 5: **UNVERIFIED**. My searches found nothing on whether these libraries need `unsafe-eval` and I did not measure bundle sizes. ProseMirror is generally eval-free as far as I know, but I did not confirm it.

### Comparison for THIS repo

| Criterion | CM6 hybrid | TipTap 3 + Markdown | Milkdown | Lexical + @lexical/markdown | BlockNote |
|---|---|---|---|---|---|
| Round-trip safety (bytes) | Exact by construction (text is the document) | Not claimed; known drift issue | Fails out of box in one spike | Escapes/encodes on export | Lossy by design (secondhand) |
| Custom syntax (`::video`, carousel) | Lezer extension + widgets | Custom tokenizer/node per block | remark plugin per block | Custom transformers (shape undocumented) | Custom blocks |
| Selection/keyboard a11y | Text area semantics; already used and tested in this app | contenteditable | contenteditable | contenteditable | contenteditable |
| Large post (200 KB) | Viewport rendering documented | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED |
| New dependencies | None | Several | Several | Several | Several |
| Maintenance risk | Same libraries already pinned | Markdown ext. is Beta | Single-maintainer, MIT | Active (Ghost uses it) | Smaller |
| CSP no eval | Already running with it | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED |
| Svelte 5 | Already integrated (Editor.svelte) | Wrapper needed | Wrapper needed | Wrapper needed | React-first |
| License | MIT | MIT (Pro extensions exist) | MIT | MIT | MPL/other: UNVERIFIED |

**Recommendation: (a), CM6 hybrid.** It is the only route where round-trip safety is a property of the design, not something we test for after the fact; it needs no new dependency; and every existing piece (autosave, checks, toolbar, shortcuts, tests) is already written against CodeMirror and Markdown text. Cost: we write the rendering of tables and blocks ourselves, and we own the cursor-edge cases.

Fallback if the spike shows cursor/IME problems are not tamable: keep the same chrome (toolbar, bubble, slash, handles, status bar) around the plain source editor, and render the block widgets only in the preview drawer. That still delivers most of the "professional editor" feel.

---

## 3. Design

### 3.1 Layout (desktop only; window 960 px minimum)

```
+----------------------------------------------------------------------------------+
| <- Posts   Title field (large, 1 line, grows)         Saved 12:41   [Preview] [Publish v] |  top bar
+----------------------------------------------------------------------------------+
| [Paragraph v] | B I S ` | link | * 1. " | pic video yt pdf table carousel | undo redo find | Source |  toolbar (sticky)
+----------------------------------------------------------------------------------+---------------+
|                                                                                  | Side panel    |
|   canvas: centred column, max-width 46rem (about 70 characters)                   |  Cover         |
|   ## Heading rendered large, ## hidden unless cursor is on the line                 |  Excerpt       |
|   Paragraph text, **bold** shown bold, marks hidden                                |  Category/label|
|   [+] [::]  <- handle at the left margin of the block under the pointer            |  Tags, Author  |
|   [ rendered video card ]                                                          |  Checks (47)   |
|                                                                                  |  Share pack    |
+----------------------------------------------------------------------------------+---------------+
| 1,482 words  8 min read | Block: Heading 2 | Line 41 | 3 checks need attention | Focus  |  status bar
+----------------------------------------------------------------------------------+
```

- **Top bar**: back, title (the front-matter title, kept in the side form too), **save state**, Preview, Publish. Wording (design, not borrowed): "Saved", "Saving...", "Offline: will retry", "Conflict: reload" (these map to the existing `saveStatus`).
- **Toolbar**: one row, grouped with thin dividers, in order: paragraph-style dropdown (Paragraph, Heading 2, Heading 3; maps to existing `p`, `h2`, `h3`), inline (bold, italic, strike, code), link, lists and quote, insert (picture, video, YouTube, PDF, table, carousel), undo/redo, find, **Source/Live** switch (Obsidian's Ctrl+E idea). Roving tabindex per the [APG toolbar pattern](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/): Tab enters/leaves, Left/Right moves, Home/End jump, `aria-label="Formatting"`. Overflow collapses from the right into a "More" menu (Blogger does the same).
- **Canvas**: reading-width column, comfortable line height, the site's article fonts and heading sizes (so what is written looks like the site; the preview drawer stays the faithful check). The monospace look goes away; **Source** view keeps monospace.
- **Bubble toolbar**: appears above a non-empty text selection inside one block: Bold, Italic, Link, Code, "Turn into" (H2, H3, Quote, List). Hidden while dragging, on an empty selection, and on a table cell range. Esc hides it and returns focus to the text. It never covers the selected text (flip below when near the top).
- **Slash menu**: `/` at the start of an empty line (Ctrl+/ anywhere, see map). Searchable list, filter as you type, Up/Down/Enter/Esc, with grouping: Text (Paragraph, Heading 2, Heading 3, Bulleted list, Numbered list, Quote, Divider, Code), Media (Picture, Video, YouTube, PDF), Data (Table, Table carousel). Recently used first (Notion does this). `aria-activedescendant` combobox pattern with focus kept in the text ([APG combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/): Down/Up move the highlight, Enter selects, Esc closes). A real `/` that is not at line start is just text. If nothing matches: "No match. Press Esc to type the slash."
- **Block handle**: on hover or keyboard focus of a block, a left-margin pair appears: `+` (opens the slash menu on a new line below) and a six-dot handle. Click on the handle opens a menu: Turn into, Move up, Move down, Duplicate, Delete. **Drag** moves the block with a drop line (Notion/Ghost pattern); moving is a text transaction (cut the line range, insert elsewhere), and Move up/Move down are the single-pointer alternative required by [WCAG 2.5.7](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/).
- **Side panel**: unchanged (cover, fields, checks, share pack, links helper). Ctrl+\ hides it. Checks keep their count in the status bar and link to the offending line.
- **Status bar**: words, reading time, current block type, checks summary, focus-mode toggle. Words and reading time are computed from the text with marks and custom lines removed (the existing `StatsStrip` logic; if it is in the side panel, move or mirror it here).

### 3.2 Inline and block rendering rules

| Source | Live view | Reveal |
|---|---|---|
| `## Title` | Heading 2 style, `## ` hidden | Line with cursor shows `## ` dimmed |
| `**x**`, `*x*`, `~~x~~`, `` `x` `` | styled, marks hidden | Marks of the node containing the cursor/selection shown |
| `[text](url)` | link-coloured text; click = popover, Ctrl+click opens in the system browser through the app's allowed-host path | Cursor inside shows full source |
| `- item`, `1. item` | bullet/number gutter, hanging indent | Line with cursor shows marker |
| `> quote` | left rule, quote style | Same |
| `---` | rule | Same |
| image + italic credit line | one figure (see 3.3) | Cursor on either line shows source |
| table | rendered table (see 3.3) | Cursor inside shows source |

Rules: never hide characters on the line being composed with an IME; hide with `Decoration.replace` only over the mark ranges and register those ranges in `EditorView.atomicRanges` so arrows skip them; when a selection spans several nodes, show marks of all of them. Raw HTML in a post is shown as source (not rendered), because the site's sanitiser rewrites it and we must not suggest it will display.

### 3.3 Custom blocks (all stay one Markdown block; the widget never owns text)

General rule: a custom block is parsed by a Lezer extension into one node (`SiteVideo`, `SiteYouTube`, `SitePdf`, `Carousel`, `Figure`). A StateField turns each into a **block** replace-widget when the selection is outside it. **Arrow-in, click, or Enter on the widget reveals the source lines** (the rich-markdoc behaviour). The widget has an "Edit" button that opens a Dialog form; the Dialog calls a pure function `buildLine(fields) -> string`, and the result replaces exactly the block's range. A block that does not parse (typo) is shown as raw text with a red underline and the check message, never silently hidden.

- **Video** `::video[caption](assets/video/x.mp4){poster=... captions=...}`: a card with the poster (if the picture is a draft or published asset; otherwise a neutral tile with a play icon), caption in italics, chips "poster" and "captions" showing present/missing, and file name. Edit dialog: caption, file (existing Video picker), poster, captions file. Source untouched except that line.
- **YouTube** `::youtube[caption](url){poster=...}`: same card with the YouTube id, a "No data is requested from YouTube in the editor" note (the live site also loads nothing until play), caption, poster. Edit validates the URL form the build accepts.
- **PDF** `::pdf[caption](assets/pdf/x.pdf){title=.. pages=..}`: file-card with title, pages, size, caption. Edit: caption, file, title, pages, size, poster.
- **Carousel** `:::carousel[Name]` ... `:::` of `#### Group` + table: one container card with the set name, a row of group chips (each `#### Group`), and the active group's table rendered; Add group / Rename / Delete group / Move group buttons, each a text transform on the block. Collapsed by default for sets longer than about 30 rows (the 192-job post is the stress case); source reveal on cursor entry.
- **Table** (GFM): rendered with the site's table style; cell text is edited by revealing the source in place, but with buttons "Add row/column", "Delete row/column", "Align" that call transforms (`insertRow(text, at)`, etc.) and **re-align the pipe layout only inside the changed table**. The first version does not edit cells in the rendered table.
- **Picture with credit** (`![alt](assets/posts/x.webp)` followed by an italic line): a figure with the image, alt text shown as a field below ("Alt text: ..." with a missing-alt warning), the credit line as a caption. Drag/paste of an image file: reads the file, runs the existing picture conversion to WebP (the `lib/picture.ts` pipeline), uploads as a draft picture, and inserts the two lines on a new block at the drop/cursor position, with the credit line placeholder selected. Source reveal on cursor entry.

### 3.4 Keyboard map

(Existing bindings in `lib/toolbar.ts` and `lib/shortcuts.ts` are kept; new ones marked +.)

| Action | Keys |
|---|---|
| Bold / Italic / Strikethrough / Code | Ctrl/Cmd+B / I / Shift+X / E |
| Link (popover; Cmd+K also in Ghost/Docs) | Ctrl/Cmd+K |
| Paragraph, Heading 2, Heading 3 | Ctrl+Alt+0 / 2 / 3; + Ctrl+Alt+1 maps to Heading 2 only if the site ever shows H1 (it does not: keep unused) |
| Numbered / bulleted list, Quote | Ctrl+Shift+7 / 8 / 9 (as now) |
| + Slash menu anywhere | Ctrl+/ (and `/` at line start) |
| + Turn selection into... | Ctrl+Shift+/ opens the bubble's menu |
| + Move block up / down | Alt+Up / Alt+Down |
| + Reveal/hide source of the block | Ctrl+Shift+E (or arrow into it) |
| + Source / Live switch | Ctrl+E |
| Undo / Redo | Ctrl+Z / Ctrl+Y or Ctrl+Shift+Z |
| Find / replace | Ctrl+F / Ctrl+H (CM search panel, restyled) |
| Save / Publish / Preview / Panel | Ctrl+S / Ctrl+Enter / Ctrl+Shift+P / Ctrl+\ (as now) |
| Focus mode | F11 (as now); + typewriter scrolling is a separate toggle (iA Writer/Typora split) |
| Command palette inside text | Ctrl+Shift+K (as now) |

Conflicts to resolve in the spike: Ctrl+E is Code today (`Mod-e`); move Code to Ctrl+Shift+C or keep Ctrl+E for Code and give Source/Live Ctrl+Shift+E. **Decision needed from the owner** (low risk: pick the second, keep existing muscle memory). Ctrl+/ is CodeMirror's toggle-comment; it is irrelevant for Markdown, so overriding is fine.

### 3.5 Accessibility checklist (WCAG 2.2 AA, desktop app)

- Text input keeps today's semantics: `role="textbox"`, `aria-multiline`, labelled by the field label and described by the hint (already in `EditorView.contentAttributes`). Rendered blocks are widgets with `role="group"` and an `aria-label` ("Video: <caption>. Press Enter to edit the source."). Hidden marks: screen readers read the DOM CodeMirror renders, so hidden syntax is not read; whether this is acceptable for blind editors is **UNVERIFIED**, hence the Source switch (Ctrl+E) is a first-class, always-present fallback and the toolbar button has a visible label in the tooltip.
- Everything a pointer can do has a keyboard path: handle menu (Move up/down), slash menu, link popover, table buttons.
- Dragging (blocks, pictures) has a non-drag alternative: Move up/down, "Add picture" button ([2.5.7, AA](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)).
- Targets at least 24 by 24 CSS px, 44 px for handle buttons on hybrid touch laptops ([2.5.8, AA](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)).
- Focus is never hidden behind the sticky toolbar or the bubble ([2.4.11, AA](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)): scroll margin = toolbar height + 8 px; the bubble never covers the caret.
- Toolbar follows the APG toolbar pattern; slash menu follows the combobox/listbox pattern with `aria-activedescendant`; menus close on Esc and return focus to the text.
- Contrast: 4.5:1 for text (all themes: owner gold, admin blue, graphite; light and dark), 3:1 for icons and focus rings; marks shown on reveal are dimmed to still meet 4.5:1; heading sizes do not rely on colour alone. Existing `e2e/support/contrast.ts` is extended to the editor canvas.
- Status messages ("Saved", "3 checks need attention", "Pasted picture added") use one polite live region; nothing flashes; motion respects reduced motion (existing rule for the app).
- Spellcheck stays on (`spellcheck="true"` is already set); it is not applied to URLs and hidden syntax if the browser allows.
- Wording rule from the repo: "email OTP" etc. is unrelated, but the app's wording test (no "Sorry", "Please", "!", no "code") applies to every new string.

### 3.6 Performance budget

Targets (mine, not measured; a spike must prove them on this machine):
- 200 KB post (about 3,500 lines, 30,000 words; the real stress post is the 192-row jobs carousel): key-press to painted frame **p95 under 16 ms, p99 under 33 ms** for typing in the middle of the document; no frame over 50 ms when moving the caret across a rendered table.
- Open a 200 KB post: first usable paint **under 400 ms**; full decoration pass in the background in under 1 s with viewport-first ordering.
- Inline decorations: built only for `view.visibleRanges` (plus a margin) in a ViewPlugin; block decorations in a StateField that is **incrementally updated**: remap existing decorations through the change and rebuild only the changed block range, recompute fully only when the syntax tree changes structure.
- Widgets: `eq()` implemented so unchanged cards are reused; images use `loading="lazy"` and fixed height placeholders to avoid layout jumps; large tables render the first 30 rows with "Show all" (the carousel's active group only).
- Parse: Lezer parses incrementally and in time-sliced chunks; no work in the `update` listener beyond a debounced autosave snapshot (existing).
- Memory: keep one copy of the text in the `EditorState`; no HTML copy.

### 3.7 Migration plan (from the current editor)

Keep unchanged: autosave and the revision/conflict flow (`lib/autosave.ts`, `Editor.svelte` save logic), the 47 checks (`lib/checks.ts`), the preview drawer (`Preview.svelte`), Publish flow and dialogs, the side panel, `lib/toolbar.ts` as the only source of syntax writes (`toolKeymap`, `Edit` objects), `lib/shortcuts.ts` as the single table, 200 KB cap, 60-second clipboard rules irrelevant here.

Stages (each shippable, each behind a "Live view" switch with Source as default until stage 4):
1. **Chrome**: restyle toolbar (grouped, dropdown, overflow), status bar (words, reading time, save state), canvas (reading width, article typography), Source/Live switch plumbing. No behaviour change in text.
2. **Inline live view**: Lezer config (GFM) + ViewPlugin hiding marks outside the selection + atomic ranges + heading/quote/list styling; bubble toolbar; link popover; paste URL on selection makes a link.
3. **Slash menu and block handles**: reuse `TOOLS` as the menu data; add move/duplicate/delete/turn-into transforms; keyboard alternatives.
4. **Custom blocks**: Lezer extensions for `::video`, `::youtube`, `::pdf`, `:::carousel`; StateField block widgets; edit dialogs; picture paste and drop; figure with credit; table buttons. Turn Live on by default after the owner's check.
5. **Polish**: typewriter scrolling, focus mode dimming, find and replace restyle, outline of headings in the status bar or side panel.

Rollback is a one-line default (Source) because the document never changed format.

### 3.8 Test plan

- **Unit (Vitest)**: every command in `lib/toolbar.ts` already returns an `Edit`; add tests for new transforms (`moveBlock`, `duplicateBlock`, `turnInto`, `insertTableRow/Column`, `buildVideoLine`, `parseVideoLine`, `carouselAddGroup`, `figureFromFile`). Parser tests: each custom block and malformed variants (missing `)`, extra spaces, quotes in attributes), plus the build's own `scripts/lib/markdown.mjs` run on the output to prove the same HTML (use the real builder in a Node test).
- **Round-trip / no-collateral-edit property test** (fast-check or a seeded generator; fast-check would be a new dev dependency: **ask the owner**, otherwise a seeded loop): generate Markdown from a grammar that includes all site syntax and a corpus of every real post in `content/posts/` (read-only); for each editing command at a random selection, assert (1) `before.slice(0, edit.from) === after.slice(0, edit.from)`, (2) `before.slice(edit.to) === after.slice(after.length - (before.length - edit.to))`, i.e. text outside the edit range is byte-identical; (3) applying the command and its inverse (undo) restores the original; (4) opening and saving a post **without edits** produces zero change (hash equality across the corpus); (5) the build output of the edited text differs from the original only inside the edited block.
- **Decoration tests** (jsdom or a real browser): hidden ranges equal exactly the mark ranges; none on the line with the cursor; atomic ranges cover them; arrow stepping through `**x**` takes the expected number of presses; IME composition on a line never hides marks.
- **Playwright e2e (Electron, existing harness)**: type in the middle of the 200 KB post and record frame times (budget above); paste a picture, drop a picture, drag a block and use Move up/down; slash menu keyboard run; bubble toolbar on selection; link popover; source switch; autosave restores; Publish flow still works; axe-style checks plus `contrast.ts` on the canvas; keyboard-only pass (no mouse) through toolbar, slash, handle menu; reduced motion; light and dark in three role themes.
- **Manual (owner)**: a screen reader pass, a real IME pass (Swahili is Latin script; test an IME anyway since the app has international users in the team?). I cannot do these here.

---

## 4. Decisions needed from the owner

1. Ctrl+E: Code (today) or Source/Live switch? Proposed: keep Code, use Ctrl+Shift+E for Source/Live.
2. Should the first version render tables in place or only show them as styled source? Proposed: styled source with row/column buttons first, rendered table second.
3. Add `fast-check` (dev only) for the property tests, or use a seeded loop? Proposed: seeded loop, no new dependency.
4. Is a "Source" fallback acceptable as the main accessibility answer for hidden marks? (No evidence either way for screen readers; needs a real test.)

## 5. Why not simply improve the look of the current editor?
A styled plain text area removes the complaint about the monospace look and costs a week, but it keeps the "I cannot see what I am writing" problem that Blogger's Compose view and Ghost solve. Stage 1 of the migration is exactly that restyle, so the owner gets the look quickly while stages 2 to 4 follow.

## 6. Spike (first week)
Deliverable: a throwaway branch (not committed here) with heading/bold/italic/link hiding, atomic ranges, one block widget for `::video`, and a 200 KB typing benchmark in Electron. Success: p95 key-to-paint under 16 ms; arrow movement over hidden marks never lands inside them; clicking a rendered block places the caret at the start of its source; IME composition on a line shows all marks; undo/redo restores the source exactly.

## 7. What I could not verify
- Blogger's current toolbar order, "Saved" wording and right sidebar (official page silent; one blog fetch timed out). Medium's help page (403) and Substack (nothing found). Ghost/Notion autosave wording, Ghost word count, Bear/iA/Craft pages (search-result summaries only, not opened).
- Exact `@lezer/markdown` extension API names (`MarkdownConfig`, `parseBlock`...): the lang-markdown README only says `extensions` takes parser extensions and links out; confirm in the spike.
- `EditorView.atomicRanges` wording from the reference (the page is 478 KB; I read the Decoration section only). The forum pitfalls are older threads from search results; retest on CodeMirror 6.44.
- Behaviour of IME, screen readers and drag selection with hidden syntax; typing latency on a 200 KB post (the numbers in 3.6 are targets).
- Bundle sizes and CSP (`unsafe-eval`) of TipTap, Milkdown, Lexical, BlockNote; ProseMirror performance on 200 KB; BlockNote's license; Milkdown's architecture page.
- TipTap issue #8519 and the Milkdown round-trip spike are secondhand (search summaries of single-developer reports), not benchmarks.
- Windows and macOS behaviour (the app is checked on Linux only).
