"""Tests of docs-site/hooks.py: each case builds a small throwaway site (its own git repository) with the real hook
and the strict build, and checks what the build says. Run: python -m unittest discover -s docs-site/tests
Needs the tools of docs-site/requirements.txt and git."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HOOKS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'hooks.py')

CONFIG = """\
site_name: Test
site_url: https://example.test/site/
repo_url: https://github.com/Example/example
docs_dir: ../docs
site_dir: build
strict: true
exclude_docs: |
  /README.md
not_in_nav: |
  /guide/*
validation:
  omitted_files: warn
  absolute_links: warn
  unrecognized_links: warn
  anchors: warn
theme:
  name: mkdocs
hooks:
  - {hooks}
extra:
  source_ref: main
nav:
  - Home: index.md
  - Other: other.md
  - Guide: guide/index.md
  - All: all-pages.md
"""

PAGES = {
    'tools/setext/README.md': 'Setext heading\n==============\n\nSecond one\n----------\n\n```\n<a id="in-code"></a>\n```\n\n<a id="explicit"></a>\n',
    'docs/README.md': '# docs\n\n- [other](other.md)\n',
    'docs/index.md': '# Home\n\n[other](other.md) and [guide](guide/index.md)\n',
    'docs/other.md': '# Other\n\nText.\n',
    'docs/guide/index.md': '# Guide\n\nText.\n',
    'tools/thing/README.md': '# Thing\n\n## A heading, with `code`\n\n## Twice\n\n## Twice\n',
    'tools/with space/file.txt': 'x\n',
    'tools/picture.png': 'x\n',
}


class Site:
    """A throwaway repository: PAGES, plus the extra files given, all added to git unless listed in `untracked`."""

    def __init__(self, extra_files=None, untracked=(), symlinks=None, config=CONFIG):
        self.root = tempfile.mkdtemp(prefix='neburyx-site-test-')
        files = dict(PAGES, **(extra_files or {}))
        for path, text in files.items():
            full = os.path.join(self.root, path)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'w', encoding='utf-8') as handle:
                handle.write(text)
        os.makedirs(os.path.join(self.root, 'docs-site'))
        with open(os.path.join(self.root, 'docs-site', 'mkdocs.yml'), 'w') as handle:
            handle.write(config.format(hooks=HOOKS))
        for link, target in (symlinks or {}).items():
            os.symlink(target, os.path.join(self.root, link))
        subprocess.run(['git', 'init', '-q'], cwd=self.root, check=True)
        for path in files:
            if path not in untracked:
                subprocess.run(['git', 'add', '-f', path], cwd=self.root, check=True)

    def build(self):
        result = subprocess.run([sys.executable, '-m', 'mkdocs', 'build', '--strict', '-f', 'docs-site/mkdocs.yml'], cwd=self.root, capture_output=True, text=True, env=dict(os.environ, NO_MKDOCS_2_WARNING='1'))
        return result.returncode, result.stdout + result.stderr

    def html(self, name):
        with open(os.path.join(self.root, 'docs-site', 'build', name), encoding='utf-8') as handle:
            return handle.read()

    def close(self):
        shutil.rmtree(self.root, ignore_errors=True)


class SiteCase(unittest.TestCase):
    def site(self, *args, **kwargs):
        made = Site(*args, **kwargs)
        self.addCleanup(made.close)
        return made

    def assertRefused(self, site, text):
        code, output = site.build()
        self.assertNotEqual(code, 0, output)
        self.assertIn(text, output)


class RepositoryLinks(SiteCase):
    def test_a_page_set_with_no_defect_builds(self):
        code, output = self.site().build()
        self.assertEqual(code, 0, output)

    def test_links_to_tracked_files_and_folders_go_to_github_at_the_ref(self):
        site = self.site({'docs/other.md': '# Other\n\n[a](../tools/thing/README.md#twice-1) [b](../tools/with%20space/file.txt) [c](../tools/thing/) [d](..) ![p](../tools/picture.png)\n'})
        code, output = site.build()
        self.assertEqual(code, 0, output)
        page = site.html('other/index.html')
        for expected in (
            'href="https://github.com/Example/example/blob/main/tools/thing/README.md#twice-1"',
            'href="https://github.com/Example/example/blob/main/tools/with%20space/file.txt"',
            'href="https://github.com/Example/example/tree/main/tools/thing"',
            'href="https://github.com/Example/example/tree/main/"',
            'src="https://raw.githubusercontent.com/Example/example/main/tools/picture.png"',
        ):
            self.assertIn(expected, page)

    def test_the_readme_of_docs_is_the_page_all_pages(self):
        site = self.site({'docs/other.md': '# Other\n\n[all](README.md)\n'})
        code, output = site.build()
        self.assertEqual(code, 0, output)
        self.assertIn('href="../all-pages/"', site.html('other/index.html'))

    def test_code_is_left_as_written(self):
        text = '# Other\n\n`[x](../tools/thing/README.md)`\n\n```\n[x](../tools/thing/README.md)\n```\n\n    [x](../tools/thing/README.md)\n\n[x]\\(../tools/thing/README.md)\n'
        site = self.site({'docs/other.md': text})
        code, output = site.build()
        self.assertEqual(code, 0, output)
        page = site.html('other/index.html')
        self.assertNotIn('blob/main', page)
        self.assertEqual(page.count('[x](../tools/thing/README.md)'), 4)
        self.assertIn('[x](../tools/thing/README.md)', page)

    def test_a_file_that_does_not_exist_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](../tools/nothing.md)\n'}), 'tools/nothing.md')

    def test_a_file_git_does_not_track_is_refused(self):
        site = self.site({'docs/other.md': '[x](../tools/untracked.md)\n', 'tools/untracked.md': '# U\n'}, untracked=('tools/untracked.md',))
        self.assertRefused(site, 'tools/untracked.md')

    def test_the_git_folder_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](../.git/config)\n'}), '.git/config')

    def test_an_anchor_a_repository_page_does_not_have_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](../tools/thing/README.md#no-such-heading)\n'}), "names an anchor that 'tools/thing/README.md' does not have")

    def test_a_tracked_file_that_was_deleted_is_refused(self):
        site = self.site({'docs/other.md': '[x](../tools/gone.md)\n', 'tools/gone.md': '# G\n'})
        os.remove(os.path.join(site.root, 'tools', 'gone.md'))
        self.assertRefused(site, 'tools/gone.md')

    def test_a_query_string_is_kept(self):
        site = self.site({'docs/other.md': '[x](../tools/thing/README.md?plain=1)\n'})
        code, output = site.build()
        self.assertEqual(code, 0, output)
        self.assertIn('blob/main/tools/thing/README.md?plain=1', site.html('other/index.html'))

    def test_a_raw_html_link_to_a_repository_file_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '<a href="../tools/thing/README.md">x</a>\n'}), "links to '../tools/thing/README.md'")

    def test_anchors_of_a_repository_page_follow_github(self):
        site = self.site({'docs/other.md': '[a](../tools/setext/README.md#setext-heading) [b](../tools/setext/README.md#second-one) [c](../tools/setext/README.md#explicit)\n'})
        code, output = site.build()
        self.assertEqual(code, 0, output)

    def test_an_id_inside_a_code_block_is_not_an_anchor(self):
        self.assertRefused(self.site({'docs/other.md': '[a](../tools/setext/README.md#in-code)\n'}), 'does not have')

    def test_a_path_outside_the_repository_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](../../outside.md)\n'}), '../../outside.md')


class StrictBuild(SiteCase):
    def test_a_broken_link_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](nope.md)\n'}), "'nope.md'")

    def test_a_broken_anchor_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](index.md#nope)\n'}), '#nope')

    def test_a_page_missing_from_the_nav_is_refused(self):
        self.assertRefused(self.site({'docs/extra.md': '# Extra\n'}), 'extra.md')

    def test_a_raw_html_link_to_a_missing_page_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '<a href="nope/">x</a>\n'}), "links to 'nope/'")

    def test_a_raw_html_link_to_a_missing_anchor_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '<a href="../index.html#nope">x</a>\n'}), 'has no such anchor')

    def test_an_absolute_link_to_a_missing_page_of_the_site_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '[x](https://example.test/site/nope/)\n'}), 'is not in the site')

    def test_an_absolute_link_to_a_page_of_the_site_is_accepted(self):
        code, output = self.site({'docs/other.md': '[x](https://example.test/site/guide/)\n'}).build()
        self.assertEqual(code, 0, output)


class BuiltPages(SiteCase):
    def test_a_single_quoted_link_to_a_missing_page_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': "<a href='nope/'>x</a>\n"}), "links to 'nope/'")

    def test_an_unquoted_link_to_a_missing_page_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '<a href=nope/>x</a>\n'}), "links to 'nope/'")

    def test_a_data_attribute_is_not_an_anchor(self):
        self.assertRefused(self.site({'docs/other.md': '<span data-id="fiction"></span>\n\n[x](#fiction)\n'}), 'has no such anchor')

    def test_a_commented_out_link_is_ignored(self):
        code, output = self.site({'docs/other.md': '<!-- <a href="nope/">x</a> -->\n\nText\n'}).build()
        self.assertEqual(code, 0, output)

    def test_a_root_relative_link_into_the_site_is_checked_against_the_site_path(self):
        code, output = self.site({'docs/other.md': '<a href="/site/guide/">x</a>\n'}).build()
        self.assertEqual(code, 0, output)
        self.assertRefused(self.site({'docs/other.md': '<a href="/site/nope/">x</a>\n'}), "links to '/site/nope/'")

    def test_a_link_out_of_the_site_directory_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': '<a href="../../../index.html">x</a>\n'}), 'is outside the site')

    def homepage_site(self, link):
        config = CONFIG.replace('  source_ref: main\n', '  source_ref: main\n  homepage: https://example.test/\n')
        return self.site({'docs/other.md': f'# Other\n\n<a href="{link}">x</a>\n'}, config=config)

    def test_a_link_to_the_homepage_above_the_site_is_accepted(self):
        code, output = self.homepage_site('https://example.test/').build()
        self.assertEqual(code, 0, output)

    def test_any_other_page_above_the_site_is_still_refused(self):
        self.assertRefused(self.homepage_site('https://example.test/pricing/'), 'is outside the site')

    def test_an_encoded_dot_segment_cannot_leave_the_site_directory(self):
        self.assertRefused(self.site({'docs/other.md': '<a href="/site/%2e%2e/mkdocs.yml">x</a>\n'}), 'is outside the site')

    def test_an_unescaped_title_in_a_paragraph_is_refused(self):
        self.assertRefused(self.site({'docs/other.md': 'A <title> placeholder swallows this.\n\n## After\n'}), '<title> elements')


class Publication(SiteCase):
    def test_two_guide_pages_that_only_link_to_each_other_are_refused(self):
        site = self.site({'docs/guide/a.md': '# A\n\n[b](b.md)\n', 'docs/guide/b.md': '# B\n\n[a](a.md)\n'})
        self.assertRefused(site, "reaches 'guide/a/index.html'")

    def test_a_symbolic_link_as_docs_is_refused(self):
        site = self.site()
        os.rename(os.path.join(site.root, 'docs'), os.path.join(site.root, 'docs-real'))
        os.symlink('docs-real', os.path.join(site.root, 'docs'))
        self.assertRefused(site, 'docs/ is a symbolic link')

    def test_a_page_that_would_be_published_where_all_pages_goes_is_refused(self):
        self.assertRefused(self.site({'docs/all-pages/index.md': '# Mine\n'}), 'all-pages/index.html')

    def test_a_guide_page_that_no_page_links_to_is_refused(self):
        self.assertRefused(self.site({'docs/guide/orphan.md': '# Orphan\n'}), "reaches 'guide/orphan/index.html'")

    def test_a_guide_page_the_index_links_to_is_accepted(self):
        code, output = self.site({'docs/guide/index.md': '# Guide\n\n[more](more.md)\n', 'docs/guide/more.md': '# More\n'}).build()
        self.assertEqual(code, 0, output)

    def test_a_symbolic_link_in_docs_is_refused(self):
        site = self.site(symlinks={'docs/secret': '../tools'})
        self.assertRefused(site, 'is a symbolic link')

    def test_a_page_named_all_pages_is_refused(self):
        self.assertRefused(self.site({'docs/all-pages.md': '# Mine\n'}), 'all-pages.md')


if __name__ == '__main__':
    unittest.main()
