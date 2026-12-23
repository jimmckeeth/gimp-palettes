#!/usr/bin/env python3
'''Looks for dead links in the documentation and in the palettes.

Prints a Markdown report. For each dead link, it suggests a copy from the
Wayback Machine, if there is one.
'''

import argparse
import json
import re
import socket
import ssl
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote, urlsplit

ROOT = Path(__file__).resolve().parent
USER_AGENT = 'Mozilla/5.0 (compatible; link-checker)'
IGNORED_HOSTS = {'localhost', 'YOUR-NAME.github.io'}
GONE = {404, 410}


def find_links(text):
    '''
    >>> find_links('See <https://a.org/x_(y)>, or [b](http://b.org/c), http://d.org.')
    ['https://a.org/x_(y)', 'http://b.org/c', 'http://d.org']
    >>> find_links('(at https://a.org) `https://b.org`')
    ['https://a.org', 'https://b.org']
    '''
    links = []
    for link in re.findall(r'https?://[^\s<>\[\]"`]+', text):
        link = link.rstrip('.,;:')
        while link.endswith(')') and link.count(')') > link.count('('):
            link = link[:-1].rstrip('.,;:')
        links.append(link)
    return links


def fetch(url, timeout):
    # Some palettes have links with spaces or accents already escaped.
    url = quote(url.partition('#')[0], safe="%/:=&?~+!$,;'@()*[]")
    request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    return urllib.request.urlopen(request, timeout=timeout)


def check(url, timeout):
    '''Returns (status, detail). The status is ok, dead or unsure.'''
    problem = None
    for _ in range(2):  # A second chance, for temporary problems.
        try:
            with fetch(url, timeout) as response:
                if response.url.partition('#')[0].rstrip('/') != url.partition('#')[0].rstrip('/'):
                    return 'ok', 'redirects to ' + response.url
                return 'ok', ''
        except urllib.error.HTTPError as e:
            if e.code in GONE:
                return 'dead', 'HTTP {0}'.format(e.code)
            # Often a site that refuses robots, but works for people.
            problem = 'unsure', 'HTTP {0}'.format(e.code)
        except (urllib.error.URLError, OSError, ValueError) as e:
            reason = getattr(e, 'reason', e)
            if isinstance(reason, socket.gaierror):
                problem = 'dead', 'the domain does not exist'
            elif isinstance(reason, ssl.SSLError):
                problem = 'unsure', 'invalid certificate'
            else:
                problem = 'unsure', str(reason) or type(reason).__name__
        except Exception as e:  # Malformed answers, such as http.client errors.
            problem = 'unsure', type(e).__name__
    return problem


def archived_copy(url, timeout):
    if urlsplit(url).netloc == 'web.archive.org':
        return None
    try:
        with urllib.request.urlopen(
                'https://archive.org/wayback/available?url=' + quote(url, safe=''),
                timeout=timeout) as response:
            snapshot = json.load(response)['archived_snapshots'].get('closest')
    except Exception:
        return None
    return snapshot and re.sub('^http:', 'https:', snapshot['url'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--timeout', type=float, default=15, help='In seconds')
    parser.add_argument('--host', action='append',
                        help='Only check the links to this host (can be repeated)')
    parser.add_argument('-t', '--test', action='store_true',
                        help='Run the self-test (doctest) of this script')
    options = parser.parse_args()
    if options.test:
        import doctest
        sys.exit(1 if doctest.testmod().failed else 0)

    links = defaultdict(set)
    for path in [*ROOT.glob('*.md'), *(ROOT / 'palettes').glob('*.gpl')]:
        for link in find_links(path.read_text(encoding='utf-8')):
            host = urlsplit(link).hostname
            if host and not {host, urlsplit(link).netloc} & IGNORED_HOSTS \
                    and (not options.host or host in options.host):
                links[link].add(path.name)
    urls = sorted(links)

    with ThreadPoolExecutor(24) as pool:
        results = dict(zip(urls, pool.map(lambda u: check(u, options.timeout), urls)))
        broken = [u for u in urls if results[u][0] != 'ok']
        copies = dict(zip(broken, pool.map(
            lambda u: archived_copy(u, options.timeout), broken)))

    dead = [u for u in urls if results[u][0] == 'dead']
    unsure = [u for u in urls if results[u][0] == 'unsure']
    moved = [u for u in urls if results[u][0] == 'ok' and results[u][1]]
    print('# Links\n\n{0} links: {1} dead, {2} to check by hand, {3} redirected.'.format(
        len(urls), len(dead), len(unsure), len(moved)))
    for title, group in [('Dead', dead), ('To check by hand', unsure), ('Redirected', moved)]:
        if group:
            print('\n## {0}\n'.format(title))
        for url in group:
            files = sorted(links[url])
            print('* <{0}>: {1}'.format(url, results[url][1]))
            print('    * In {0}{1}'.format(
                ', '.join(files[:3]),
                ' and {0} more'.format(len(files) - 3) if len(files) > 3 else ''))
            if copies.get(url):
                print('    * Archived: <{0}>'.format(copies[url]))
    sys.exit(1 if dead else 0)


if __name__ == '__main__':
    main()
