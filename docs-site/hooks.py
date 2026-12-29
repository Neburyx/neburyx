"""Build hook of the documentation site (MkDocs). It does four things; every failure is a warning, and the build is strict.

1. Links to files outside docs/. The pages link to the README of a domain pack, a deploy file, a tool's README. On
   GitHub those relative links work; on the site they would point nowhere. While a page is converted, a link whose
   target is a file or folder tracked by git, outside docs/, becomes a GitHub address at the ref `extra.source_ref`
   (a picture becomes a raw address). A link to a Markdown file with a `#fragment` is checked against that file's
   headings. A link to anything that git does not track (a missing, ignored or untracked path, `.git`) is left as it
   is, so the strict build refuses it. The files in docs/ are not changed, so they read the same on GitHub.
2. The page list. docs/README.md cannot be the page of that name on the site, because the home page is
   docs/index.md and a README and an index in one folder collide. It is published as all-pages.md, and the links
   that name docs/README.md point there. A file named all-pages.md in docs/ is refused.
3. The publication boundary. A symbolic link in docs/, or docs/ itself, is refused before any file is read: the build
   would follow it out of docs/.
4. The built site, read with an HTML parser. Every link, picture and script of every built page that points into the
   site, however it is written (relative, root-relative, absolute, in raw HTML), apart from the exact address in
   `extra.homepage`, must resolve to a file inside the
   site and to an anchor on it; a page must not hold a second <title> or another element that swallows the text that
   follows it (an unescaped <title> in a paragraph did); and every page must be reachable by links from the home
   page, so a page of the user guide that the guide's index does not reach is refused.

A link written as raw HTML to a file outside docs/ is not rewritten, and the check of the built site refuses it; write
it as a Markdown link.
"""

import logging
import os
import re
import subprocess
from html.parser import HTMLParser
from urllib.parse import quote, unquote, urljoin, urlsplit

import markdown
from markdown.extensions import Extension
from markdown.treeprocessors import Treeprocessor
from mkdocs.exceptions import PluginError
from mkdocs.structure.files import File
from pymdownx.slugs import slugify

log = logging.getLogger('mkdocs.hooks.neburyx')

ALL_PAGES = 'all-pages.md'
state = {}


def on_config(config):
    docs_dir = os.path.abspath(config['docs_dir'])
    if os.path.islink(config['docs_dir'].rstrip(os.sep)):
        raise PluginError('docs/ is a symbolic link; the site is built from the files of docs/ only')
    for folder, names, entries in os.walk(docs_dir):
        for name in names + entries:
            if os.path.islink(os.path.join(folder, name)):
                raise PluginError(f'{os.path.relpath(os.path.join(folder, name), docs_dir)} is a symbolic link; the site is built from the files of docs/ only')
    repo_root = subprocess.run(['git', '-C', docs_dir, 'rev-parse', '--show-toplevel'], check=True, capture_output=True, text=True).stdout.strip()
    tracked = subprocess.run(['git', '-C', repo_root, 'ls-files', '-z'], check=True, capture_output=True, text=True).stdout.split('\0')
    owner_repo = urlsplit(config['repo_url']).path.strip('/')
    ref = config['extra']['source_ref']
    state.update(
        docs_dir=docs_dir,
        repo_root=os.path.realpath(repo_root),
        tracked={path for path in tracked if path},
        blob=f'https://github.com/{owner_repo}/blob/{ref}/',
        tree=f'https://github.com/{owner_repo}/tree/{ref}/',
        raw=f'https://raw.githubusercontent.com/{owner_repo}/{ref}/',
        edit=f'https://github.com/{owner_repo}/edit/{ref}/docs/README.md',
        page_dir=docs_dir,
        slugs={},
    )
    config['markdown_extensions'].append(RepositoryLinks())
    return config


def on_files(files, config):
    text = open(os.path.join(state['docs_dir'], 'README.md'), encoding='utf-8').read()
    # the first line of the README is its folder name; the page says what it is
    generated = File.generated(config, ALL_PAGES, content=re.sub(r'\A# docs\n', '# All pages\n', text, count=1))
    for existing in files:
        if existing.dest_uri == generated.dest_uri:
            raise PluginError(f"docs/{existing.src_uri} would be published where the page list of docs/README.md goes ({generated.dest_uri}); rename it")
    files.append(generated)
    return files


def on_page_markdown(markdown, page, config, files):
    # the page is converted right after this call, on the same thread, so the extension below knows where it is
    state['page_dir'] = os.path.dirname(os.path.join(state['docs_dir'], page.file.src_uri))
    if page.file.src_uri == ALL_PAGES:
        page.edit_url = state['edit']
    return markdown


class Ids(HTMLParser):
    """The explicit anchors (id and name attributes) of a page, apart from those of its headings."""

    def __init__(self):
        super().__init__()
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get('id') and not re.fullmatch(r'h[1-6]', tag):
            self.ids.add(attrs['id'])
        if tag == 'a' and attrs.get('name'):
            self.ids.add(attrs['name'])


def heading_slugs(path):
    """The anchors GitHub makes for the headings (and the explicit ids) of a Markdown file, which Python-Markdown reads."""
    if path not in state['slugs']:
        reader = markdown.Markdown(extensions=['toc', 'fenced_code', 'tables'])
        html = reader.convert(open(os.path.join(state['repo_root'], path), encoding='utf-8').read())
        found, pending = set(), list(reader.toc_tokens)
        ids = Ids()
        ids.feed(html)
        found.update(ids.ids)
        names = []
        while pending:
            token = pending.pop(0)
            names.append(token['name'])
            pending = token['children'] + pending
        for name in names:
            slug = slugify(case='lower')(name, '-')
            candidate, count = slug, 0
            while candidate in found:
                count += 1
                candidate = f'{slug}-{count}'
            found.add(candidate)
        state['slugs'][path] = found
    return state['slugs'][path]


def repository_address(attribute, target):
    """The address for a link or picture target relative to the page, or None to leave it as it is."""
    parts = urlsplit(target)
    if parts.scheme or parts.netloc or not parts.path or parts.path.startswith('/'):
        return None
    resolved = os.path.normpath(os.path.join(state['page_dir'], unquote(parts.path)))
    if resolved == os.path.join(state['docs_dir'], 'README.md'):
        relative = os.path.relpath(os.path.join(state['docs_dir'], ALL_PAGES), state['page_dir']).replace(os.sep, '/')
        return relative + (f'#{parts.fragment}' if parts.fragment else '')
    if resolved == state['docs_dir'] or resolved.startswith(state['docs_dir'] + os.sep):
        return None
    relative = os.path.relpath(os.path.realpath(resolved), state['repo_root']).replace(os.sep, '/')
    if relative.startswith('..'):
        return None
    on_disk = os.path.join(state['repo_root'], relative)
    is_file = relative in state['tracked'] and os.path.isfile(on_disk)
    is_folder = os.path.isdir(on_disk) and (relative == '.' or any(path.startswith(relative + '/') for path in state['tracked']))
    if not (is_file or is_folder):
        return None
    if is_file and parts.fragment and relative.endswith('.md') and unquote(parts.fragment) not in heading_slugs(relative):
        log.warning(f"A link to '{target}' names an anchor that '{relative}' does not have")
    base = state['raw'] if attribute == 'src' and is_file else state['blob'] if is_file else state['tree']
    address = base + ('' if relative == '.' else quote(relative))
    return address + (f'?{parts.query}' if parts.query else '') + (f'#{parts.fragment}' if parts.fragment else '')


class RepositoryLinksProcessor(Treeprocessor):
    def run(self, root):
        for element in root.iter():
            attribute = 'href' if element.tag == 'a' else 'src' if element.tag == 'img' else None
            if attribute and element.get(attribute):
                address = repository_address(attribute, element.get(attribute))
                if address is not None:
                    element.set(attribute, address)


class RepositoryLinks(Extension):
    def extendMarkdown(self, md):
        # after the inline patterns have made the links (20), before MkDocs reads them (0)
        md.treeprocessors.register(RepositoryLinksProcessor(md), 'neburyx-repository-links', 10)


LINKS = {'a': 'href', 'link': 'href', 'img': 'src', 'script': 'src', 'source': 'src', 'iframe': 'src'}
# elements whose start swallows the text after it, up to an end tag that a paragraph does not have
SWALLOWING = ('textarea', 'plaintext', 'xmp', 'noembed', 'noframes')


class PageScan(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.ids, self.titles, self.swallowing = [], set(), 0, set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in LINKS and attrs.get(LINKS[tag]) is not None:
            self.links.append(attrs[LINKS[tag]])
        if attrs.get('id'):
            self.ids.add(attrs['id'])
        if tag == 'a' and attrs.get('name'):
            self.ids.add(attrs['name'])
        if tag == 'title':
            self.titles += 1
        if tag in SWALLOWING:
            self.swallowing.add(tag)


def on_post_build(config):
    site_dir = os.path.abspath(config['site_dir'])
    base = config['site_url'].rstrip('/') + '/'
    base_parts = urlsplit(base)
    home = config['extra'].get('homepage')
    scans = {}
    for folder, _, names in os.walk(site_dir):
        for name in names:
            if name.endswith('.html'):
                scan = PageScan()
                scan.feed(open(os.path.join(folder, name), encoding='utf-8').read())
                scans[os.path.relpath(os.path.join(folder, name), site_dir).replace(os.sep, '/')] = scan
    edges = {name: set() for name in scans}
    for name, scan in scans.items():
        if scan.titles != 1:
            log.warning(f"The built page '{name}' has {scan.titles} <title> elements, not one: look for an unescaped <title> in its Markdown")
        for tag in sorted(scan.swallowing):
            log.warning(f"The built page '{name}' has a <{tag}> element, which swallows the text that follows it: look for it in its Markdown")
        page_url = urljoin(base, name[:-len('index.html')] if name.endswith('index.html') else name)
        for link in scan.links:
            parts = urlsplit(urljoin(page_url, link))
            if parts.scheme not in ('http', 'https') or parts.netloc != base_parts.netloc:
                continue
            if urljoin(page_url, link) == home:  # the way back to the website the documentation is part of
                continue
            if not parts.path.startswith(base_parts.path):
                log.warning(f"The built page '{name}' links to '{link}', which is outside the site")
                continue
            relative = unquote(parts.path[len(base_parts.path):])
            target = os.path.normpath(os.path.join(site_dir, relative))
            if target != site_dir and not target.startswith(site_dir + os.sep):  # an encoded `..` is a dot segment to a browser
                log.warning(f"The built page '{name}' links to '{link}', which is outside the site")
                continue
            if os.path.isdir(target):
                target = os.path.join(target, 'index.html')
            target_name = os.path.relpath(target, site_dir).replace(os.sep, '/')
            if not os.path.isfile(target):
                log.warning(f"The built page '{name}' links to '{link}', which is not in the site")
                continue
            if target_name in scans:
                if target_name != '404.html':
                    edges[name].add(target_name)
                if parts.fragment and unquote(parts.fragment) not in scans[target_name].ids:
                    log.warning(f"The built page '{name}' links to '{link}', and that page has no such anchor")
    reached, queue = {'index.html'}, ['index.html']
    while queue:
        for target in edges.get(queue.pop(), ()):
            if target not in reached:
                reached.add(target)
                queue.append(target)
    for name in sorted(set(scans) - reached - {'404.html'}):
        log.warning(f"No chain of links from the home page reaches '{name}'; list it in the nav or link to it from a page that is")
