# CV viewer and biography edit

Record of the work done on 1 December 2026 for the Academic Portfolio. The biography degree sentence was corrected, and the site gained a CV viewer that shows the PDF in the browser, with a separate download action. Nothing from this work was committed, pushed, or deployed.

The dev server used throughout was `npm run dev` (`astro dev --port 8000`), already running at `http://localhost:8000/`.

---

## Biography

The About text said the degree was “Computer Science and Engineering.” The requested sentence is:

> I completed my Bachelor of Science in Computer Science at BRAC University in 2025.

That sentence lived in two places. The education data already said Bachelor of Science in Computer Science, May 2021–May 2025, Graduated with Distinction 2025, so `src/data/education.ts` and `knowledge-base/education.md` were left as they were.

Updated:

- `src/data/site.ts`, first biography paragraph
- `src/components/About.astro`, the matching first paragraph

The supervisor link and the CAM-PoEm link in About stayed. The About section at `http://localhost:8000/#about` showed the new sentence.

---

## CV that was already on disk

A real PDF was already present. No filename or placeholder PDF was invented.

| | |
|---|---|
| File | `public/documents/Zaid_Rehman_CV.pdf` |
| Duplicate | `Zaid_Rehman_CV.pdf` at the repo root, same bytes |
| Size | 122,735 bytes |
| SHA-256 | `bfc63eb02d19d9ffd4c0f4caafc66545e35cd9fe4a2deb1cf918e16582ab9549` |
| Format | PDF 1.5, 2 pages, last written 19 November 2026 |
| Contents checked | Zaid Rehman, BSc Computer Science, BRAC University, May 2021–May 2025, CGPA 3.53/4.00 |

The served file, `public/documents/Zaid_Rehman_CV.pdf`, is committed so Vercel builds include it. The repo-root copy stays gitignored.

`src/lib/cv.ts` sets `cvAvailable` with `existsSync` on `public/documents/${site.cvFilename}` when the server starts. The file was already there, so the dev server did not need a restart for availability.

`vercel.json` only sets `framework: astro` and `buildCommand: npm run vercel-build`. It has no header rules, and none were added. The static file is already served as `Content-Type: application/pdf` with no `Content-Disposition`.

| Address | Role |
|---|---|
| `http://localhost:8000/documents/Zaid_Rehman_CV.pdf` | Local static file |
| `https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf` | Public file URL |

The chat assistant still points at that public PDF. `src/data/public-contact.ts` and `tests/rag/contact-intent.test.ts` were left alone. The assistant’s public CV URL stays `https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf`.

---

## What the viewer had to do

1. Use the real PDF. Do not invent a filename or placeholder content.
2. Host it as a static asset under `public/documents/`. It was already there, so it stayed.
3. View CV opens the PDF in a new tab with `target="_blank"` and `rel="noopener noreferrer"`.
4. View CV does not use the HTML `download` attribute.
5. Download CV is a separate, optional action.
6. Serve the PDF as `Content-Type: application/pdf` and display it inline where the browser supports it. Inspect existing Vercel and Astro config before adding headers.
7. Update CV links on the homepage, in navigation, and in the CV section.
8. If the PDF is missing, do not create a fake link. The CV section keeps “Email me to request a CV,” and nav falls back to `/#cv`.
9. Keep the existing design, typography, responsiveness, and accessibility.
10. Test the PDF URL, new-tab behaviour, the download action, and a local production build.

Do not deploy to Vercel, push to GitHub, or modify production data.

---

## Links

Shared markup is `src/components/CvFileLink.astro`.

| `kind` | `href` | Extra attributes |
|---|---|---|
| `view` | `/cv` (`site.cvViewPath`) | `target="_blank"`, `rel="noopener noreferrer"`, screen-reader text “(opens in a new tab)”. No `download`. |
| `download` | `/documents/Zaid_Rehman_CV.pdf` (`site.cvPath`) | `download="Zaid_Rehman_CV.pdf"`. No `target`. |

`src/data/site.ts` holds the three fields:

```ts
cvPath: "/documents/Zaid_Rehman_CV.pdf",
cvViewPath: "/cv",
cvFilename: "Zaid_Rehman_CV.pdf",
```

Where the component is used:

- `src/components/Hero.astro`. When `cvAvailable` is true, the link list has View CV and Download CV. When the file is missing, the list has a mailto labelled “CV” with `aria-label="Request CV by email"`.
- `src/components/Nav.astro`. Desktop and mobile. When the item is `/#cv` and the PDF exists, the visible label stays “CV” and the link opens `/cv` in a new tab. The mobile menu still closes on click. When the PDF is missing, nav CV stays `/#cv`.
- `src/components/Cv.astro`. When the PDF exists, one paragraph: View CV, muted “(PDF)”, a muted separator, Download CV. When it is missing: “Email me to request a CV.”

Nav “CV” opens the viewer. It no longer scrolls to the on-page `#cv` section. That section remains and still has both actions.

README section “Add or replace the CV” matches this behaviour. The served PDF is committed, and a push publishes the replacement.

---

## Why View does not point at the PDF

Clicking a View link whose address ended in `.pdf` opened Internet Download Manager’s “Download File Info” dialog for `http://localhost:8000/documents/Zaid_Rehman_CV.pdf`. IDM intercepts clicks whose address ends in `.pdf`.

View was moved to `/cv`, an HTML page. The click itself is not a PDF address, so IDM does not catch it. The page then loads the document.

---

## How the viewer got the filename

Three displays were tried on `/cv`.

1. A base64 `<object data="data:application/pdf;base64,...">`. Chrome showed the fallback “The CV could not be displayed in this browser.”
2. A blob URL from `URL.createObjectURL`. The PDF rendered. The toolbar and Windows Save As used a UUID such as `4de5709b-1eab-4bad-b239-8237727b38fa`. Chrome names a blob document from that UUID.
3. An iframe whose address ended in `/cv/file`, served by `src/pages/cv/file.ts`. The PDF rendered, and the response sent `Content-Disposition: inline; filename="Zaid_Rehman_CV.pdf"`, but the toolbar title was `file`. Chrome’s PDF toolbar uses the last segment of the URL. That route file also briefly failed to parse because a `---` frontmatter line had been left in a `.ts` file. The line was removed, the route returned 200, and then the file was deleted because the toolbar name was wrong.

The working address is `/cv/Zaid_Rehman_CV.pdf`. The toolbar and Save As take the name from that last segment. `Content-Disposition` is still sent as `inline; filename="Zaid_Rehman_CV.pdf"`.

After a reload of `http://localhost:8000/cv`, the PDF toolbar reads `Zaid_Rehman_CV.pdf`. The tab title is the same. The document is the two-page CV.

---

## Request path

```text
View CV  →  /cv                         HTML page, new tab
              iframe src
           →  /cv/Zaid_Rehman_CV.pdf     PDF bytes, inline

Download CV  →  /documents/Zaid_Rehman_CV.pdf
                download="Zaid_Rehman_CV.pdf"
```

`src/pages/cv.astro` is the HTML page. It checks that `public/documents/Zaid_Rehman_CV.pdf` exists. If it does not, the response is 404 and the page says “This CV is not available.” The document title is `Zaid_Rehman_CV.pdf`.

On a wide screen with a fine pointer, an iframe fills the window and loads `/cv/Zaid_Rehman_CV.pdf`, so the browser’s own PDF viewer keeps the filename. On a phone, or any viewport narrower than 900px, Chrome’s viewer inside that frame draws the page larger than the screen and clips it to one page. Those screens render both pages with PDF.js, each scaled to the screen width, and the page scrolls from page 1 to page 2.

`src/pages/cv/[file].ts` is an on-demand route (`export const prerender = false`). It accepts only the param `Zaid_Rehman_CV.pdf`. Any other name returns 404 as plain text.

Lookup order:

1. Read `public/documents/Zaid_Rehman_CV.pdf` from `process.cwd()`.
2. If that file is missing, fetch `{origin}/documents/Zaid_Rehman_CV.pdf`.
3. If both fail, return 404 as plain text: “This CV is not available.”

Success headers:

| Header | Value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `inline; filename="Zaid_Rehman_CV.pdf"` |
| `X-Content-Type-Options` | `nosniff` |
| `Cache-Control` | `public, max-age=3600` |

A HEAD of `http://localhost:8000/cv/Zaid_Rehman_CV.pdf` returned 200 with `application/pdf` and the inline disposition above.

On Vercel the function filesystem does not contain `public/`. The endpoint then depends on the static file being present at `/documents/Zaid_Rehman_CV.pdf`. A git-only deploy omits the PDF unless it is copied in before the build. That is already noted in the README. `includeFiles` was not added, and `vercel.json` was not given header rules.

The Vercel adapter only persists CSP headers for static files, so a prerendered extensionless file could not be relied on to force `Content-Type` and `Content-Disposition`. The on-demand route sets those headers at runtime.

The iframe URL ends in `.pdf`. If a download manager starts intercepting that iframe request, keep the View `<a>` on `/cv`. Do not point View back at `/documents/Zaid_Rehman_CV.pdf`.

---

## Replace the CV

The site serves one file: `public/documents/Zaid_Rehman_CV.pdf`. Keep that exact name. The PDF at the repo root is ignored by the site.

On this machine, save the new PDF over that path, then reload View CV. The viewer reads the file on each request, so the dev server does not need a restart when a file that is already there is replaced. The browser may keep the previous PDF for up to an hour (`Cache-Control: public, max-age=3600`). If the old CV is still on screen, hard-refresh the viewer tab.

Vercel builds from git. `public/documents/Zaid_Rehman_CV.pdf` is tracked, so the published CV is the file in the commit being built. The repo-root PDF stays gitignored and is not served.

To publish an update, replace `public/documents/Zaid_Rehman_CV.pdf`, commit that file, and push. Commit `6da6a37` shipped the viewer without the PDF, so production stayed on “Email me to request a CV.” Tracking the served file is what turns View CV and Download CV on in the next build.

On Vercel the viewer route cannot read `public/` from the function filesystem. It falls back to fetching `/documents/Zaid_Rehman_CV.pdf` from the deployed static files. Download CV uses that same static file. Both therefore show the PDF that was in `public/documents/` when the build ran.

---

## What was checked

On the running dev server:

- About text matches the new degree sentence.
- View from the hero and from desktop and mobile nav opens `/cv` in a new tab.
- `/cv` displays both pages of the CV.
- The viewer title is `Zaid_Rehman_CV.pdf`.
- The PDF endpoint returns `application/pdf` and an inline disposition with that filename.
- Download CV points at the static PDF with the download attribute and does not use `target="_blank"`.

The IDE browser does not run Internet Download Manager, so the IDM dialog was diagnosed from the Edge screenshot. A Download click in that IDE browser also did not leave `Zaid_Rehman_CV.pdf` in the user’s Downloads folder. What was confirmed there was the `download` attribute and that the page stayed on `/`.

`npm run build` (`astro build`) was run twice. `/` and `/publications` prerendered, then the Vercel adapter failed in `copyDependenciesToFunction` / `fileURLToPath` with “The URL must be of scheme file.” That happens on this Windows path (`D:\personal projects\Academic-Portfolio` contains a space) and it happened after prerender. Those runs were before `/cv` existed, so `dist` from them does not include the viewer. The adapter was not patched. `npm run vercel-build` was not run, because that command also ingests the RAG knowledge base. `astro preview` was not started. Nothing was deployed.

---

## Files

| File | Change |
|---|---|
| `src/data/site.ts` | Degree sentence; `cvViewPath` and `cvFilename` |
| `src/components/About.astro` | Same degree sentence |
| `src/components/CvFileLink.astro` | New shared view and download link |
| `src/components/Hero.astro` | View and Download when the PDF exists |
| `src/components/Nav.astro` | CV opens `/cv` when the PDF exists |
| `src/components/Cv.astro` | View and Download, or the email fallback |
| `src/pages/cv.astro` | Full-page viewer |
| `src/pages/cv/[file].ts` | Inline PDF under the real filename |
| `README.md` | How view and download behave, and the gitignore note |
| `docs/CV_VIEWER.md` | This record |

`src/pages/cv/file.ts` was created and then deleted. The PDF files were not rewritten.

---

## Left undone

- No git commit.
- No push.
- No Vercel deploy.
- No change to production data or to the assistant’s public CV URL.
- No second production build after the viewer pages existed. The earlier `astro build` still fails in the Vercel adapter on this Windows path, after static prerender.
