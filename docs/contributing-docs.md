# Working on the documentation

The pages in `docs/` are also published as a website at <https://neburyx.github.io/neburyx/docs/>. The pages are plain Markdown and read the same on GitHub and on the site. This page says how to preview the site and how it is deployed.

## What is published

The site holds the pages of `docs/` and nothing else: `docs/index.md` is the home page, the navigation is the `nav` list in `docs-site/mkdocs.yml`, and the user guide is the folder `docs/guide/`. A page you add must be listed in that `nav` (a page of `docs/guide/` is reached from the guide's index and need not be, but the guide's index must link to it). The build fails on a page that is not listed, or that no chain of links from the home page reaches, so a page is not left out by mistake.

A link from a page to a file outside `docs/` (source, `deploy/`, `tools/`) keeps its relative form in the Markdown, which works on GitHub. On the site the build (`docs-site/hooks.py`) turns it into a link to that file on GitHub, at the `main` branch, and checks the anchor when the target is a Markdown file. A link to a file that git does not track (missing, ignored or not added yet) fails the build. The build also checks every link of the built pages, raw HTML links included, so a link written as raw HTML to a file outside `docs/` fails: write it as a Markdown link. A symbolic link in `docs/` is refused, so nothing outside `docs/` can reach the site. In Markdown text, write a literal placeholder such as `<name>` in backticks or as `&lt;name&gt;`; a bare one is read as an HTML tag, and the build fails on one that swallows the rest of the page.

## Preview it on your machine

You need Python 3.12 or later. The site tools are pinned in `docs-site/requirements.txt` with their checksums, are not part of the product's `pnpm` workspace, and are installed into a throwaway environment:

```bash
python3 -m venv /tmp/neburyx-docs-venv
/tmp/neburyx-docs-venv/bin/pip install --require-hashes --only-binary=:all: -r docs-site/requirements.txt
/tmp/neburyx-docs-venv/bin/mkdocs serve -f docs-site/mkdocs.yml
```

Open <http://127.0.0.1:8000/neburyx/docs/>. The page reloads when you save a file. To run what the deployment runs, the tests of the build hook and then the strict build, which fails on a broken link, a broken anchor or a page missing from the navigation:

```bash
/tmp/neburyx-docs-venv/bin/python -m unittest discover -s docs-site/tests
/tmp/neburyx-docs-venv/bin/mkdocs build --strict -f docs-site/mkdocs.yml
```

The site is written to `docs-site/build/`, which git ignores. To change a pinned version, edit `docs-site/requirements.in`, install `pip-tools` (`pip install pip-tools==7.7.0`, the version that made the present lock) in a throwaway environment on Python 3.12 and run `pip-compile --generate-hashes --strip-extras --allow-unsafe -o docs-site/requirements.txt docs-site/requirements.in`.

The theme, Material for MkDocs, is in maintenance: its maintainers announce critical fixes and security updates until 5 May 2027, and name Zensical, a successor that reads the same `mkdocs.yml`, as its replacement. The build prints that notice on every run. Plan the move before that date; it is a change of `docs-site/` only, and the Markdown in `docs/` stays as it is.

## Deployment

The deployment is automatic. A push to `main` that changes `docs/`, `README.md`, `docs-site/` or `.github/workflows/pages.yml` runs the workflow `Pages` (`.github/workflows/pages.yml`): it builds the site with the strict build and copies it into the folder `neburyx/docs/` of the repository `Neburyx/neburyx.github.io`, which GitHub Pages serves. The rest of that repository is the product website, which this workflow does not touch. The workflow can also be started by hand from the Actions tab. Nothing is published from any other branch. A build that fails publishes nothing and leaves the previous site in place.

The workflow publishes only when the repository variable `DOCS_PUBLISH` is `on`. It needs the private half of a deploy key of `Neburyx/neburyx.github.io` with write access, saved as the Actions secret `DOCS_KEY`. The person who owns the repositories creates that key once. Keep Pages turned off in this repository: while it is on, it answers for every address under `/neburyx/` and hides the website.
