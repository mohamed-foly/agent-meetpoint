"""Run dashboard regressions with Python Playwright and local axe-core.

Run against an existing loopback dashboard, or let this process own Vite:
    AXE_SCRIPT=/path/to/axe.min.js python apps/web/tests/browser_checks.py
    AXE_SCRIPT=/path/to/axe.min.js python apps/web/tests/browser_checks.py --start-vite

Environment options:
    BASE_URL        Default http://127.0.0.1:5180 (legacy WEB_URL also accepted).
    BROWSER_PATH    Optional Chromium executable; otherwise Playwright's browser.
    CHROMIUM_ARGS   JSON array of additional arguments, or shell-style arguments.
    AXE_SCRIPT     Existing axe.min.js; also searched in web/root node_modules.
    NODE_BINARY    Node 24+ executable for existing TypeScript fixtures and Vite.
    START_VITE     1 starts/stops Vite in this process; also --start-vite.
    OUTPUT_DIR     Default apps/web/test-results/browser-checks; also --output.
    SCREENSHOTS    1 enables screenshots; also --screenshots; off by default.

No dependencies are installed. Observer data, SSE, and writes are fixtures.
Unexpected API requests fail instead of reaching a real hub; external requests
are blocked. This verifies the browser implementation, not hub/bridge transport.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time
from urllib.error import URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[3]
LOOPBACK = ('127.0.0.1', 'localhost', '::1')
VIEWS = {
    'Overview': ('.overview', 'Overview'), 'List': ('.list-view', 'Agents'),
    'Tasks': ('.wf-tasks', 'Tasks'), 'Graph': ('.network', 'Network'),
    'Scheduled': ('.wf-schedules', 'Scheduled'),
    'Activity': ('.activity-full .wf-feed', 'Activity'), 'Guide': ('.guide', 'Guide'),
    'Settings': ('.settings-page', 'Settings'),
}
STREAM = """
window.testStreams = [];
window.EventSource = class extends EventTarget {
  constructor(url) {
    super(); this.url = url; this.closed = false; window.testStreams.push(this);
    setTimeout(() => { if (!this.closed) this.onopen?.(new Event('open')); }, 0);
  }
  close() { this.closed = true; }
};
window.emitPoolEvent = event => {
  for (const source of window.testStreams.filter(source => !source.closed))
    source.dispatchEvent(new MessageEvent(event.type, {data: JSON.stringify(event)}));
};
"""


def enabled(name):
    return os.environ.get(name, '').lower() in ('1', 'true', 'yes')


def configuration():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--start-vite', action='store_true', default=enabled('START_VITE'))
    parser.add_argument('--screenshots', action='store_true', default=enabled('SCREENSHOTS'))
    parser.add_argument('--output', type=Path, default=Path(os.environ.get(
        'OUTPUT_DIR', ROOT / 'apps/web/test-results/browser-checks')))
    args = parser.parse_args()
    args.base = os.environ.get('BASE_URL', os.environ.get('WEB_URL', 'http://127.0.0.1:5180')).rstrip('/')
    parsed = urlparse(args.base)
    if parsed.scheme not in ('http', 'https') or parsed.hostname not in LOOPBACK or parsed.query or parsed.fragment:
        parser.error('BASE_URL must be an HTTP(S) loopback URL without a query or fragment.')
    args.node = os.environ.get('NODE_BINARY', 'node')
    args.browser = os.environ.get('BROWSER_PATH')
    raw = os.environ.get('CHROMIUM_ARGS', '[]')
    try:
        args.chromium_args = json.loads(raw) if raw.lstrip().startswith('[') else shlex.split(raw)
    except ValueError as error:
        parser.error(f'Invalid CHROMIUM_ARGS: {error}')
    if not isinstance(args.chromium_args, list) or not all(isinstance(item, str) for item in args.chromium_args):
        parser.error('CHROMIUM_ARGS must contain only string arguments.')
    candidates = [Path(os.environ['AXE_SCRIPT'])] if os.environ.get('AXE_SCRIPT') else [
        ROOT / 'apps/web/node_modules/axe-core/axe.min.js', ROOT / 'node_modules/axe-core/axe.min.js',
    ]
    args.axe = next((path for path in candidates if path.is_file()), None)
    if args.axe is None:
        parser.error('Set AXE_SCRIPT to an existing local axe.min.js; this check installs no dependencies.')
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    return args


def save_report(config, report):
    (config.output / 'results.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


@contextmanager
def web_server(config):
    process, log = None, None
    try:
        if config.start_vite:
            parsed = urlparse(config.base)
            if parsed.scheme != 'http' or parsed.path not in ('', '/'):
                raise ValueError('--start-vite requires an HTTP loopback origin without a path.')
            log = (config.output / 'vite.log').open('w', encoding='utf-8')
            process = subprocess.Popen([
                config.node, str(ROOT / 'apps/web/node_modules/vite/bin/vite.js'),
                '--host', parsed.hostname, '--port', str(parsed.port or 80), '--strictPort',
            ], cwd=ROOT / 'apps/web', stdout=log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 30
        while True:
            if process and process.poll() is not None:
                raise RuntimeError(f'Vite exited with {process.returncode}; see {config.output / "vite.log"}.')
            try:
                with urlopen(config.base, timeout=1) as response:
                    if response.status == 200:
                        break
            except (URLError, TimeoutError, OSError):
                pass
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Dashboard not reachable at {config.base}; start it or use --start-vite.')
            time.sleep(0.1)
        yield
    finally:
        if process:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        if log:
            log.close()


@contextmanager
def journey(config, report, name):
    report['step'] = name
    result = {'name': name, 'passed': False}
    report['journeys'].append(result)
    save_report(config, report)
    try:
        yield
        result['passed'] = True
    finally:
        save_report(config, report)


def navigate(page, view):
    selector, label = VIEWS[view]
    link = page.get_by_role('navigation', name='Workspace', exact=True).get_by_role(
        'link', name=re.compile('^' + re.escape(label)))
    link.click()
    expect(link).to_have_attribute('aria-current', 'page')
    expect(page.get_by_role('heading', name=label, exact=True, level=1)).to_be_visible()
    expect(page.locator(selector)).to_be_visible()


def settings_choice(page, group, label):
    previous = parse_qs(urlparse(page.url).query).get('view', ['Overview'])[0]
    if previous != 'Settings':
        navigate(page, 'Settings')
    page.get_by_role('group', name=group, exact=True).get_by_role('radio', name=label, exact=True).check()
    if previous != 'Settings':
        navigate(page, previous)


def theme(page, value):
    settings_choice(page, 'Color mode', value.capitalize())
    expect(page.locator('html')).to_have_attribute('data-theme', value)


def theme_family(page, value):
    settings_choice(page, 'Color theme', value.capitalize())
    expect(page.locator('html')).to_have_attribute('data-theme-family', value)


def disclosure(locator, opened=True):
    if (locator.get_attribute('open') is not None) != opened:
        locator.locator(':scope > summary').click()


def audit(config, report, page, label):
    page.evaluate("""async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }""")
    if not page.evaluate('typeof window.axe !== "undefined"'):
        page.add_script_tag(path=str(config.axe))
    violations = page.evaluate("""async () => {
      const result = await axe.run(document, {
        runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}
      });
      return result.violations.map(({id, impact, nodes}) => ({
        id, impact, nodes: nodes.map(({target, failureSummary}) => ({target, failureSummary}))
      }));
    }""")
    result = {
        'view': label, 'width': page.viewport_size['width'],
        'theme': page.locator('html').get_attribute('data-theme'),
        'overflow': page.evaluate('document.documentElement.scrollWidth > innerWidth + 1'),
        'axeViolations': violations,
    }
    contrast_targets = [node['target'] for violation in violations if violation['id'] == 'color-contrast'
                        for node in violation['nodes']]
    if contrast_targets:
        result['contrastStyles'] = page.evaluate("""targets => targets.map(parts => {
          const selector = parts.join(' '), element = document.querySelector(selector);
          if (!element) return {selector, unavailable: true};
          const style = getComputedStyle(element);
          return {selector, color: style.color, background: style.backgroundColor,
            parentColor: getComputedStyle(element.parentElement).color,
            bodyColor: getComputedStyle(document.body).color, textToken: style.getPropertyValue('--text'),
            fontWeight: style.fontWeight, theme: document.documentElement.dataset.theme};
        })""", contrast_targets)
    if config.screenshots:
        filename = re.sub(r'[^a-z0-9-]+', '-', f'{result["width"]}-{result["theme"]}-{label}'.lower()) + '.png'
        folder = config.output / 'screenshots'
        folder.mkdir(exist_ok=True)
        page.screenshot(path=str(folder / filename), full_page=True)
        result['screenshot'] = f'screenshots/{filename}'
    report['audits'].append(result)
    save_report(config, report)


class Workspace:
    """Isolated fixture state. API writes never reach the application server."""

    def __init__(self, browser, config, report, snapshot, width=1440, color='light', demo=False):
        self.config, self.report, self.snapshot = config, report, snapshot
        self.seq = snapshot['lastEventSeq']
        self.snapshots, self.cancel_attempts, self.snapshot_status = 0, 0, 200
        self.create_attempts, self.create_request_id = 0, None
        self.demo = demo
        self.context = browser.new_context(
            viewport={'width': width, 'height': 900 if width < 800 else 1050},
            reduced_motion='reduce', color_scheme=color, locale='en-US', timezone_id='UTC',
        )
        self.context.set_default_timeout(10000)
        self.context.add_init_script(STREAM)
        self.context.route('**/*', self.route)
        self.context.on('page', lambda page: page.on('pageerror', lambda error: report['pageErrors'].append(str(error))))
        self.page = self.context.new_page()

    def route(self, route):
        request, parsed = route.request, urlparse(route.request.url)
        if parsed.hostname not in LOOPBACK:
            self.report['blockedExternalRequests'].append(request.url)
            route.abort()
        elif parsed.path == '/api/observe/snapshot' and request.method == 'GET' and not self.demo:
            self.snapshots += 1
            route.fulfill(status=self.snapshot_status, json=self.snapshot if self.snapshot_status == 200 else {
                'error': {'code': 'UNAVAILABLE', 'message': 'Fixture hub unavailable'},
            })
        elif parsed.path.startswith('/api/'):
            self.report['mockedRequests'].append({'method': request.method, 'path': parsed.path})
            if parsed.path == '/api/observe/schedules/schedule-pending' and request.method == 'DELETE' and not self.demo:
                assert request.post_data_json == {'confirmation': 'delete'}
                assert 'authorization' not in request.headers, 'Local owner dashboard should not require an agent token'
                self.cancel_attempts += 1
                if self.cancel_attempts == 1:
                    route.fulfill(status=403, json={'error': {
                        'code': 'FORBIDDEN', 'message': 'Fixture dashboard authorization failed.',
                    }})
                else:
                    pending = next(item for item in self.snapshot['schedules'] if item['id'] == 'schedule-pending')
                    route.fulfill(json={**pending, 'status': 'canceled', 'nextRunAt': None})
            elif parsed.path == '/api/observe/schedules' and request.method == 'POST' and not self.demo:
                payload = request.post_data_json
                self.create_attempts += 1
                if self.create_attempts == 1:
                    self.create_request_id = payload['requestId']
                    route.fulfill(status=500, json={'error': {'code': 'INTERNAL', 'message': 'Fixture uncertain response'}})
                else:
                    assert payload['requestId'] == self.create_request_id, 'Retry must reuse the request ID'
                    now = int(time.time() * 1000)
                    due = int(datetime.fromisoformat(payload['trigger']['at']).timestamp() * 1000)
                    schedule = {'id': 'web-' + payload['requestId'], 'owner': payload['sender'], 'trigger': payload['trigger'], 'action': payload['action'], 'status': 'pending', 'nextRunAt': due, 'leaseUntil': None, 'createdAt': now, 'updatedAt': now}
                    if 'note' in payload:
                        schedule['note'] = payload['note']
                    route.fulfill(json={'schedule': schedule, 'dueUtc': payload['trigger']['at'], 'dueLocal': payload['trigger']['at']})
            elif parsed.path == '/api/agents/archived-worker/restore'  and request.method == 'POST' and not self.demo:
                assert request.post_data_json == {}, 'Restore must send an empty request body'
                agent = next(item for item in self.snapshot['agents'] if item['name'] == 'archived-worker')
                route.fulfill(json={**agent, 'archivedAt': None, 'restoredAt': int(time.time() * 1000)})
            elif parsed.path == '/api/agents/codex-1/rename' and request.method == 'POST' and not self.demo:
                assert request.post_data_json == {'displayName': 'Confirmed reviewer'}
                agent = next(item for item in self.snapshot['agents'] if item['name'] == 'codex-1')
                route.fulfill(json={**agent, 'displayName': 'Confirmed reviewer', 'displayNameSource': 'manual'})
            else:
                self.report['unexpectedRequests'].append({'method': request.method, 'path': parsed.path})
                route.fulfill(status=501, json={'error': {'code': 'UNAVAILABLE', 'message': 'Unexpected fixture API request'}})
        else:
            route.continue_()

    def open(self, view='Overview'):
        self.seq = self.snapshot['lastEventSeq']
        self.page.goto(f'{self.config.base}/?{"mock=1&" if self.demo else ""}view={view}')
        expect(self.page.locator('.connection-status')).to_have_text('Demo data' if self.demo else 'Connected')
        expect(self.page.locator(VIEWS[view][0])).to_be_visible()

    def emit(self, kind, payload, at=None):
        self.seq += 1
        self.page.evaluate('(event) => window.emitPoolEvent(event)', {
            'seq': self.seq, 'at': at if at is not None else int(time.time() * 1000),
            'type': kind, 'payload': payload,
        })

    def close(self):
        self.context.close()


def render_matrix(browser, config, report, fixture):
    with journey(config, report, 'Eight views in desktop/mobile and light/dark themes'):
        for width in (1440, 390):
            for color in ('light', 'dark'):
                workspace = Workspace(browser, config, report, fixture, width, color)
                try:
                    page = workspace.page
                    workspace.open()
                    assert workspace.snapshots > 0, 'The observer fixture was not loaded'
                    for view in VIEWS:
                        report['step'] = f'{width}px {color} {view}'
                        navigate(page, view)
                        if view == 'List':
                            expect(page.locator('.directory-count').filter(has_text='agents')).to_contain_text('7 of 8 agents')
                            expect(page.locator('.mobile-directory' if width < 800 else '.desktop-directory')).to_be_visible()
                        if view == 'Graph':
                            expect(page.locator('.graph-node').first).to_be_visible()
                            expect(page.locator('[data-node="archived-worker"]')).to_have_count(0)
                            assert page.locator('.graph-node').evaluate_all("""nodes => nodes.every(node =>
                              node.getBoundingClientRect().width >= 210 && [...node.querySelectorAll('text')].every(text =>
                                text.getBoundingClientRect().right <= node.getBoundingClientRect().right + 1))"""), 'Unreadable or clipped network nodes'
                        audit(config, report, page, VIEWS[view][1])
                finally:
                    workspace.close()


def core_journeys(browser, config, report, fixture):
    workspace = Workspace(browser, config, report, fixture)
    page = workspace.page
    try:
        workspace.open('List')
        directory = page.locator('.list-view')
        with journey(config, report, 'Directory search, sorting, and navigation/reload persistence'):
            search = directory.get_by_role('searchbox', name='Search agents', exact=True)
            search.fill('build-host')
            expect(page.locator('.desktop-directory tbody tr')).to_have_count(1)
            page.reload()
            expect(search).to_have_value('build-host')
            search.fill('')
            directory.get_by_label('Provider', exact=True).select_option('codex')
            directory.get_by_label('Presence', exact=True).select_option('online')
            expect(page.locator('.directory-count').filter(has_text='agents')).to_contain_text('4 of 8 agents')
            header = directory.get_by_role('columnheader', name='Name', exact=False)
            header.get_by_role('button').click()
            expect(header).to_have_attribute('aria-sort', 'ascending')
            header.get_by_role('button').click()
            expect(header).to_have_attribute('aria-sort', 'descending')
            navigate(page, 'Tasks')
            navigate(page, 'List')
            expect(directory.get_by_label('Provider', exact=True)).to_have_value('codex')
            page.reload()
            expect(directory.get_by_label('Presence', exact=True)).to_have_value('online')
            expect(header).to_have_attribute('aria-sort', 'descending')
            directory.get_by_role('button', name='Clear filters', exact=True).click()

        with journey(config, report, 'Archive metadata, shared stale quotas, restore, and live re-archive'):
            directory.get_by_label('Archive', exact=True).select_option('include')
            archived = page.locator('.desktop-directory [data-agent="archived-worker"]')
            expect(archived.locator('.last-seen')).to_contain_text('ago')
            expect(archived.locator('.last-seen time')).to_have_attribute('title')
            expect(archived.locator('.label-origin')).to_have_text('derived')
            quota = directory.locator('.account-quotas')
            disclosure(quota)
            for account in ('account-main', 'account-secondary'):
                expect(quota.locator(f'[data-account="{account}"]')).to_have_count(1)
            expect(quota.locator('[data-account="account-secondary"] .quota-freshness')).to_contain_text('Stale, last read')
            disclosure(quota.locator('details'))
            quota.get_by_label('Warning at %', exact=True).fill('40')
            expect(quota.get_by_label('Warning at %', exact=True)).to_have_value('40')
            audit(config, report, page, 'Agents expanded quota metadata')
            page.set_viewport_size({'width': 390, 'height': 900})
            theme_family(page, 'classic')
            theme(page, 'dark')
            theme_family(page, 'relay')
            audit(config, report, page, 'Agents expanded quota metadata')
            directory.get_by_label('Archive', exact=True).select_option('only')
            row = page.locator('.mobile-directory [data-agent="archived-worker"]')
            row.get_by_role('button', name='Restore', exact=True).click()
            expect(page.locator('.directory-count').filter(has_text='agents')).to_contain_text('0 of 8 agents')
            directory.get_by_label('Archive', exact=True).select_option('include')
            expect(page.locator('.directory-count').filter(has_text='agents')).to_contain_text('8 of 8 agents')
            workspace.emit('agent.joined', next(agent for agent in fixture['agents'] if agent['name'] == 'archived-worker'))
            directory.get_by_label('Archive', exact=True).select_option('exclude')
            expect(page.locator('.directory-count').filter(has_text='agents')).to_contain_text('7 of 8 agents')
            expect(page.locator('.mobile-directory [data-agent="archived-worker"]')).to_have_count(0)
            disclosure(quota, False)
            page.set_viewport_size({'width': 1440, 'height': 1050})
            theme(page, 'light')

        with journey(config, report, 'Channel directory and accessible drawer focus restoration'):
            directory.get_by_role('button', name=re.compile('^Channels')).click()
            channels = directory.locator('.channel-directory')
            expect(channels).to_be_visible()
            assert 'dm:0a000000' not in channels.inner_text(), 'Raw DM identifier used as display label'
            opener = channels.get_by_role('button', name='#general', exact=True)
            opener.click()
            drawer = page.get_by_role('dialog')
            expect(drawer.get_by_role('heading', name='#general', exact=True)).to_be_focused()
            page.keyboard.press('Escape')
            expect(drawer).to_have_count(0)
            expect(opener).to_be_focused()

        with journey(config, report, 'Task search, list layout, exact details, and preserved context'):
            navigate(page, 'Tasks')
            tasks = page.locator('.wf-tasks')
            tasks.get_by_role('searchbox', name='Search tasks', exact=True).fill('no-such-task-fixture')
            expect(tasks.get_by_role('heading', name='No matching tasks', exact=True)).to_be_visible()
            tasks.get_by_role('button', name='Clear filters', exact=True).last.click()
            tasks.get_by_role('button', name='List', exact=True).click()
            card = tasks.locator('.wf-task-card').filter(has_text=fixture['tasks'][0]['title'])
            disclosure(card)
            expect(card.locator('.wf-detail-grid')).to_contain_text(fixture['tasks'][0]['id'])
            navigate(page, 'Overview')
            navigate(page, 'Tasks')
            expect(card).to_have_attribute('open', '')
            expect(tasks.get_by_role('button', name='List', exact=True)).to_have_attribute('aria-pressed', 'true')
            tasks.get_by_role('searchbox', name='Search tasks', exact=True).fill('no-such-task-fixture')
            navigate(page, 'Overview')
            page.locator('.work-row').filter(has_text=fixture['tasks'][0]['title']).click()
            expect(page.get_by_role('heading', name='Tasks', exact=True, level=1)).to_be_visible()
            inspection = tasks.locator('.wf-focus-inspection')
            expect(inspection.locator('.wf-detail-grid')).to_contain_text(fixture['tasks'][0]['id'])
            expect(inspection.locator('.wf-task-card > summary')).to_be_focused()
            expect(tasks.get_by_role('searchbox', name='Search tasks', exact=True)).to_have_value('no-such-task-fixture')
            inspection.get_by_role('button', name='Close inspection', exact=True).click()
            expect(tasks.get_by_role('searchbox', name='Search tasks', exact=True)).to_be_focused()
            tasks.get_by_role('button', name='Clear filters', exact=True).last.click()

        with journey(config, report, 'Schedule cancellation preserves confirmation on failure, then retries'):
            navigate(page, 'Scheduled')
            card = page.locator('.wf-schedule-card.schedule-pending')
            card.get_by_text('Cancel schedule', exact=True).click()
            confirmation = card.get_by_label(re.compile('^Type delete to confirm'))
            expect(confirmation).to_have_attribute('required', '')
            expect(card.get_by_role('button', name='Confirm cancel', exact=True)).to_be_disabled()
            confirmation.fill('delete')
            card.get_by_role('button', name='Confirm cancel', exact=True).click()
            expect(card.get_by_role('alert')).to_contain_text('Fixture dashboard authorization failed')
            expect(confirmation).to_have_value('delete')
            expect(card).to_have_count(1)
            card.get_by_role('button', name='Confirm cancel', exact=True).click()
            expect(page.locator('.wf-schedule-card.schedule-pending')).to_have_count(0)
            expect(page.locator('.wf-schedule-card.schedule-canceled')).to_have_count(1)
            assert workspace.cancel_attempts == 2, 'Cancellation duplicated an explicit request'

        with journey(config, report, 'Create schedule preserves draft and idempotency key on retry'):
            page.get_by_role('button', name='New schedule', exact=True).click()
            page.get_by_label(re.compile('^Schedule on behalf of')).select_option('claude-lead')
            page.get_by_label('Recipient', exact=True).select_option('@codex-1')
            message = page.get_by_label('Message', exact=True)
            message.fill('Fixture message to reviewer')
            page.get_by_label('Label (optional)', exact=True).fill('Fixture reminder')
            page.get_by_role('button', name='Schedule message', exact=True).click()
            expect(page.locator('.schedule-composer [role="alert"]')).to_contain_text('Fixture uncertain response')
            expect(message).to_have_value('Fixture message to reviewer')
            page.get_by_role('button', name='Schedule message', exact=True).click()
            expect(page.locator('.wf-schedule-card.schedule-pending')).to_contain_text('Fixture reminder')
            assert workspace.create_attempts == 2

        with journey(config, report, 'Schedule help opens the canonical Guide; legacy links preserve observer access'):
            page.get_by_text('How to schedule a message', exact=True).click()
            with page.expect_popup() as popup:
                page.get_by_role('link', name=re.compile('^Read the scheduling guide')).click()
            guide = popup.value
            try:
                expect(guide.get_by_role('heading', name='Guide', exact=True, level=1)).to_be_visible()
                expect(guide.locator('#guide-scheduling')).to_have_attribute('open', '')
                expect(guide.locator('#guide-scheduling')).to_contain_text('pool_schedule')
                guide.goto(f'{config.base}/scheduling.html?token=fixture-observer-access')
                expect(guide.get_by_role('heading', name='Guide', exact=True, level=1)).to_be_visible()
                expect(guide.locator('#guide-scheduling')).to_have_attribute('open', '')
                assert parse_qs(urlparse(guide.url).query).get('token') == ['fixture-observer-access']
            finally:
                guide.close()

        with journey(config, report, 'Keyboard activity filters and safe structured content'):
            navigate(page, 'Activity')
            feed = page.locator('.wf-feed')
            feed.get_by_role('button', name='Filter activity', exact=True).click()
            agent = feed.get_by_role('combobox', name='Agent', exact=True)
            agent.fill('build-host')
            choices = feed.get_by_role('listbox', name='Agent choices', exact=True)
            expect(choices.get_by_role('option')).to_have_count(1)
            agent.press('ArrowDown')
            expect(agent).to_have_attribute('aria-expanded', 'true')
            assert agent.get_attribute('aria-activedescendant')
            audit(config, report, page, 'Activity keyboard filter options')
            agent.press('Enter')
            expect(feed.get_by_role('heading', name='No matching activity', exact=True)).to_be_visible()
            feed.get_by_role('button', name='Clear agent filter', exact=True).click()
            channel = feed.get_by_role('combobox', name='Channel', exact=True)
            channel.fill('general')
            feed.get_by_role('option', name='#general', exact=True).click()
            expect(feed.locator('.wf-feed-row')).to_have_count(2)
            feed.get_by_role('checkbox', name='Only tasks', exact=True).check()
            feed.get_by_role('button', name='Clear filters', exact=True).first.click()
            expect(feed.get_by_role('checkbox', name='Only tasks', exact=True)).not_to_be_checked()
            expect(feed.locator('.wf-feed-row')).to_have_count(3)
            untrusted = feed.locator('[data-message-seq="3"]')
            disclosure(untrusted.locator('.wf-message'))
            disclosure(untrusted.locator('.wf-message-body details'))
            expect(untrusted.locator('pre')).to_contain_text('<img src=x onerror=')
            assert untrusted.locator('img').count() == 0 and not page.evaluate('window.injected === true')
            message = {**fixture['messages'][0], 'messageId': 'unsafe-url-fixture', 'seq': 100,
                       'parts': [{'url': 'javascript:window.injected=true', 'mediaType': 'text/plain', 'filename': 'Unsafe file'}]}
            workspace.emit('message.created', message)
            unsafe = feed.locator('[data-message-seq="100"]')
            disclosure(unsafe.locator('.wf-message'))
            expect(unsafe.locator('.message-file code')).to_have_text('Unsafe file')
            expect(unsafe.locator('.message-file a')).to_have_count(0)

        with journey(config, report, 'Task status coalescing, paused activity, and resume-latest feedback'):
            feed = page.locator('.wf-feed')
            task = fixture['tasks'][0]
            status_message = next(message for message in fixture['messages'] if message['messageId'] == 'status-fixture')
            count = feed.locator('.wf-feed-row').count()
            workspace.emit('task.status', {'taskId': task['id'], 'status': task['status'], 'by': task['assignee']}, status_message['createdAt'])
            expect(feed.locator('.wf-feed-row')).to_have_count(count)
            if feed.get_by_role('button', name='Following latest', exact=True).count():
                feed.get_by_role('button', name='Following latest', exact=True).click()
            message = {**fixture['messages'][0], 'messageId': 'paused-fixture', 'seq': 101,
                       'createdAt': int(time.time() * 1000), 'parts': [{'text': 'New activity for a paused reader.'}]}
            workspace.emit('message.created', message)
            update = feed.get_by_role('button', name=re.compile(r'^\d+ new updates?$'))
            expect(update).to_be_visible()
            expect(feed.get_by_role('button', name='Follow latest', exact=True)).to_have_attribute('aria-pressed', 'false')
            update.click()
            expect(feed.get_by_role('button', name='Following latest', exact=True)).to_have_attribute('aria-pressed', 'true')

        with journey(config, report, 'Per-recipient delivery/read receipts merge live in activity and drawer'):
            feed = page.locator('.wf-feed')
            message = feed.locator('[data-message-seq="1"]')
            disclosure(message.locator('.wf-message'))
            for recipient, label in (('codex-1', 'Unacknowledged'), ('codex-2', 'Delivered, unread'), ('owner', 'Read acknowledged')):
                receipt = message.locator('.delivery-status li').filter(has=page.locator(f'span[title="{recipient}"]'))
                expect(receipt.locator('.delivery-label')).to_have_text(label)
            message.locator('.wf-feed-sender button').click()
            drawer = page.get_by_role('dialog')
            expect(drawer).to_be_visible()
            expect(drawer.locator('[data-message-seq="2"] .delivery-label')).to_have_text('Unacknowledged')
            snapshots = workspace.snapshots
            for read, label in ((False, 'Delivered, unread'), (True, 'Read acknowledged')):
                workspace.emit('message.delivery', {'deliveries': [
                    {'seq': 1, 'agent': 'codex-1', 'channel': 'general', 'delivered': True, 'read': read},
                ]})
                for region in (message, drawer.locator('[data-message-seq="1"]')):
                    receipt = region.locator('.delivery-status li').filter(has=page.locator('span[title="codex-1"]'))
                    expect(receipt.locator('.delivery-label')).to_have_text(label)
            assert workspace.snapshots == snapshots, 'Receipt events reloaded the snapshot'
            page.keyboard.press('Escape')

        with journey(config, report, 'Network activation, pan/zoom preservation, and movement alternatives'):
            navigate(page, 'Graph')
            node = page.locator('[data-node="claude-lead"]')
            for key in ('Enter', 'Space'):
                node.focus()
                page.keyboard.press(key)
                expect(page.get_by_role('dialog')).to_be_visible()
                page.keyboard.press('Escape')
                expect(node).to_be_focused()
            canvas, world = page.locator('.network-svg'), page.locator('[data-graph-world]')
            page.get_by_role('button', name='Full screen', exact=True).click()
            expect(page.get_by_role('button', name='Exit expanded view', exact=True)).to_be_visible()
            page.get_by_role('button', name='Exit expanded view', exact=True).click()
            expect(page.get_by_role('button', name='Full screen', exact=True)).to_be_visible()
            canvas.focus()
            before = world.get_attribute('transform')
            page.keyboard.press('ArrowLeft')
            expect(world).not_to_have_attribute('transform', before)
            page.get_by_role('button', name='Zoom in', exact=True).click()
            manual = world.get_attribute('transform')
            workspace.emit('agent.activity', {'agent': 'claude-lead', 'activity': 'Preserve the network view',
                                             'activityAt': int(time.time() * 1000), 'activitySource': 'manual'})
            expect(node.locator('.node-activity')).to_contain_text('Preserve')
            expect(world).to_have_attribute('transform', manual)
            disclosure(page.locator('.graph-arrange'))
            page.get_by_label('Move canvas or node', exact=True).select_option('claude-lead')
            before = node.get_attribute('transform')
            page.get_by_role('button', name='Move down', exact=True).click()
            expect(node).not_to_have_attribute('transform', before)
            disclosure(page.locator('.graph-arrange'), False)
            page.get_by_role('button', name='Reset view', exact=True).click()
            page.get_by_role('checkbox', name='Include offline', exact=True).check()
            expect(page.locator('[data-node="codex-2"]')).to_have_count(1)
            expect(page.locator('[data-node="archived-worker"]')).to_have_count(0)
            page.get_by_role('combobox', name='Node limit', exact=True).select_option('20')
            expect(page.get_by_role('combobox', name='Node limit', exact=True)).to_have_value('20')
            assert page.locator('.graph-node').count() <= 20
            fits = int(canvas.get_attribute('data-fit-count'))
            page.get_by_role('button', name='Fit to view', exact=True).click()
            page.wait_for_function('(count) => Number(document.querySelector(".network-svg").dataset.fitCount) > count', arg=fits)

        with journey(config, report, 'Codex rename stays pending until bridge confirmation'):
            page.locator('[data-node="codex-1"]').focus()
            page.keyboard.press('Enter')
            drawer = page.get_by_role('dialog')
            drawer.get_by_text('Identity & aliases', exact=True).click()
            drawer.get_by_label('Display name', exact=True).fill('Confirmed reviewer')
            drawer.get_by_role('button', name='Save name', exact=True).click()
            expect(drawer.get_by_role('button', name='Retry rename', exact=True)).to_be_enabled()
            expect(drawer.get_by_label('Display name', exact=True)).to_be_editable()
            expect(drawer.get_by_role('heading', name='codex-1', exact=True)).to_be_visible()
            workspace.emit('agent.rename', {'agent': 'codex-1', 'displayName': 'Confirmed reviewer'})
            expect(drawer.get_by_role('heading', name='codex-1', exact=True)).to_be_visible()
            agent = next(item for item in fixture['agents'] if item['name'] == 'codex-1')
            workspace.emit('agent.joined', {**agent, 'displayName': 'Confirmed reviewer', 'displayNameSource': 'manual'})
            expect(drawer.get_by_role('heading', name='Confirmed reviewer', exact=True)).to_be_visible()
            expect(drawer.get_by_text('Display name confirmed by the Codex bridge.', exact=True)).to_be_visible()
            audit(config, report, page, 'Agent identity details')
            page.set_viewport_size({'width': 390, 'height': 900})
            audit(config, report, page, 'Agent identity details mobile')
            page.keyboard.press('Escape')
            page.set_viewport_size({'width': 1440, 'height': 1050})

        with journey(config, report, 'Activity sidebar resizing, Guide disclosure, and browser history'):
            navigate(page, 'Overview')
            page.get_by_role('button', name='Activity panel', exact=True).click()
            audit(config, report, page, 'Overview with narrow activity panel')
            page.get_by_label('Activity panel width', exact=True).select_option('wide')
            splitter = page.get_by_role('separator', name='Resize activity panel', exact=True)
            expect(splitter).to_have_attribute('aria-valuenow', '440')
            splitter.focus()
            page.keyboard.press('ArrowRight')
            expect(splitter).to_have_attribute('aria-valuenow', '420')
            navigate(page, 'Guide')
            page.get_by_text('When the hub disconnects', exact=True).click()
            expect(page.get_by_text('The workspace keeps its last received data and reconnects automatically.', exact=False)).to_be_visible()
            page.go_back()
            expect(page.get_by_role('heading', name='Overview', level=1, exact=True)).to_be_visible()
            expect(splitter).to_have_attribute('aria-valuenow', '420')
    finally:
        workspace.close()


def appearance_settings(browser, config, report, fixture):
    with journey(config, report, 'Settings previews, live theme changes, keyboard choice, history, and persistence'):
        workspace = Workspace(browser, config, report, fixture)
        page = workspace.page
        try:
            workspace.open()
            expect(page.locator('.topbar').get_by_role('combobox')).to_have_count(0)
            page.get_by_role('button', name='Activity panel', exact=True).click()
            navigate(page, 'Settings')
            expect(page.get_by_role('button', name='Activity panel', exact=True)).to_have_count(0)
            expect(page.locator('.theme-preview-window')).to_have_count(4)
            relay = page.get_by_role('radio', name='Relay', exact=True)
            classic = page.get_by_role('radio', name='Classic', exact=True)
            expect(relay).to_be_checked()
            relay.focus()
            page.keyboard.press('ArrowRight')
            expect(classic).to_be_checked()
            expect(page.locator('html')).to_have_attribute('data-theme-family', 'classic')
            page.get_by_role('radio', name='Dark', exact=True).check()
            expect(page.locator('html')).to_have_attribute('data-theme', 'dark')
            audit(config, report, page, 'Settings Classic dark')
            page.go_back()
            expect(page.locator('.overview')).to_be_visible()
            expect(page.locator('.activity-region')).to_be_visible()
            page.go_forward()
            expect(page.locator('.settings-page')).to_be_visible()
            page.reload()
            expect(classic).to_be_checked()
            expect(page.get_by_role('radio', name='Dark', exact=True)).to_be_checked()
            expect(page.locator('html')).to_have_attribute('data-theme', 'dark')
            page.get_by_role('radio', name='System', exact=True).check()
            page.emulate_media(color_scheme='light')
            expect(page.locator('html')).to_have_attribute('data-theme', 'light')
            page.emulate_media(color_scheme='dark')
            expect(page.locator('html')).to_have_attribute('data-theme', 'dark')
            page.get_by_role('radio', name='Light', exact=True).check()
            page.emulate_media(color_scheme='light')
            page.emulate_media(color_scheme='dark')
            expect(page.locator('html')).to_have_attribute('data-theme', 'light')
            page.get_by_role('button', name='Reset appearance', exact=True).click()
            expect(relay).to_be_checked()
            expect(page.get_by_role('radio', name='System', exact=True)).to_be_checked()
            expect(page.locator('html')).to_have_attribute('data-theme', 'dark')
            expect(page.get_by_role('button', name='Reset appearance', exact=True)).to_be_disabled()
            page.set_viewport_size({'width': 320, 'height': 900})
            audit(config, report, page, 'Settings narrow mobile')
        finally:
            workspace.close()


def operational_states(browser, config, report, fixture):
    with journey(config, report, 'Empty workspace differs from unavailable hub; retry recovers'):
        empty = Workspace(browser, config, report, {
            'agents': [], 'channels': [], 'tasks': [], 'messages': [], 'events': [], 'lastEventSeq': 0,
        }, width=390)
        try:
            empty.open()
            expect(empty.page.get_by_role('heading', name='Your pool is ready for agents', exact=True)).to_be_visible()
            audit(config, report, empty.page, 'Empty workspace')
        finally:
            empty.close()
        offline = Workspace(browser, config, report, fixture, width=390)
        try:
            offline.snapshot_status = 503
            offline.page.goto(config.base)
            expect(offline.page.get_by_role('heading', name='Waiting for the local hub', exact=True)).to_be_visible()
            expect(offline.page.locator('.stat-value')).to_have_count(0)
            audit(config, report, offline.page, 'Unavailable hub')
            navigate(offline.page, 'Settings')
            offline.page.get_by_role('radio', name='Classic', exact=True).check()
            expect(offline.page.locator('html')).to_have_attribute('data-theme-family', 'classic')
            audit(config, report, offline.page, 'Settings without hub')
            offline.page.go_back()
            expect(offline.page.get_by_role('heading', name='Waiting for the local hub', exact=True)).to_be_visible()
            offline.snapshot_status = 200
            offline.page.get_by_role('button', name='Retry connection', exact=True).click()
            expect(offline.page.locator('.connection-status')).to_have_text('Connected')
            expect(offline.page.locator('.overview')).to_be_visible()
        finally:
            offline.close()

    with journey(config, report, 'Demo edits, alias validation, local appearance, and unsaved-change recovery'):
        demo = Workspace(browser, config, report, fixture, demo=True, width=390)
        try:
            page = demo.page
            demo.open()
            before_requests = len(report['mockedRequests'])
            page.locator('.roster-row').filter(has_text='codex-1').first.click()
            drawer = page.get_by_role('dialog')
            drawer.get_by_text('Identity & aliases', exact=True).click()
            name = drawer.get_by_label('Display name', exact=True)
            name.fill('Demo reviewer')
            page.keyboard.press('Escape')
            expect(drawer.get_by_text('Discard unsaved edits?', exact=True)).to_be_visible()
            drawer.get_by_role('button', name='Keep editing', exact=True).click()
            expect(name).to_have_value('Demo reviewer')
            expect(name).to_be_focused()
            drawer.get_by_role('button', name='Save name', exact=True).click()
            expect(drawer.get_by_role('heading', name='Demo reviewer', exact=True)).to_be_visible()
            alias = drawer.get_by_label('New alias', exact=True)
            alias.fill('Bad Alias')
            drawer.get_by_role('button', name='Add alias', exact=True).click()
            expect(drawer.get_by_role('alert')).to_contain_text('2–40')
            expect(alias).to_have_value('Bad Alias')
            alias.fill('reviewer')
            drawer.get_by_role('button', name='Add alias', exact=True).click()
            drawer.get_by_role('button', name='Remove alias @reviewer', exact=True).click()
            expect(drawer.get_by_role('button', name='Remove alias @reviewer', exact=True)).to_have_count(0)
            drawer.get_by_text('Appearance', exact=True).click()
            drawer.get_by_role('button', name='Research icon', exact=True).click()
            drawer.get_by_role('button', name='rose color', exact=True).click()
            drawer.get_by_role('button', name='Close details', exact=True).click()
            page.reload()
            page.locator('.roster-row').filter(has_text='codex-1').first.click()
            drawer = page.get_by_role('dialog')
            drawer.get_by_text('Appearance', exact=True).click()
            expect(drawer.get_by_role('button', name='Research icon', exact=True)).to_have_attribute('aria-pressed', 'true')
            expect(drawer.get_by_role('button', name='rose color', exact=True)).to_have_attribute('aria-pressed', 'true')
            assert len(report['mockedRequests']) == before_requests, 'Demo edits attempted an API request'
        finally:
            demo.close()


def run():
    config = configuration()
    report = {
        'completed': False, 'startedAt': datetime.now(timezone.utc).isoformat(), 'step': 'load fixture',
        'baseUrl': config.base, 'screenshotsEnabled': config.screenshots,
        'audits': [], 'journeys': [], 'pageErrors': [], 'mockedRequests': [],
        'unexpectedRequests': [], 'blockedExternalRequests': [],
    }
    save_report(config, report)
    try:
        fixture = json.loads(subprocess.check_output([
            config.node, '--input-type=module', '-e',
            "import { metadataSnapshot } from './apps/web/tests/fixture.ts'; console.log(JSON.stringify(metadataSnapshot()));",
        ], cwd=ROOT, encoding='utf-8'))
        with web_server(config), sync_playwright() as playwright:
            options = {'headless': True, 'args': ['--disable-background-networking', *config.chromium_args]}
            if config.browser:
                options['executable_path'] = config.browser
            browser = playwright.chromium.launch(**options)
            try:
                core_journeys(browser, config, report, fixture)
                appearance_settings(browser, config, report, fixture)
                operational_states(browser, config, report, fixture)
                render_matrix(browser, config, report, fixture)
            finally:
                browser.close()
        assert not report['pageErrors'], report['pageErrors']
        assert not report['unexpectedRequests'], report['unexpectedRequests']
        assert not report['blockedExternalRequests'], report['blockedExternalRequests']
        failing = [item for item in report['audits'] if item['overflow'] or item['axeViolations']]
        assert not failing, f'{len(failing)} render/accessibility audits failed; see results.json.'
        report['completed'], report['step'] = True, 'complete'
    except Exception as error:
        report['error'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        report['finishedAt'] = datetime.now(timezone.utc).isoformat()
        save_report(config, report)
        print(json.dumps({
            'completed': report['completed'], 'audits': len(report['audits']),
            'failedAudits': sum(bool(item['overflow'] or item['axeViolations']) for item in report['audits']),
            'journeysPassed': sum(item['passed'] for item in report['journeys']),
            'journeysTotal': len(report['journeys']), 'pageErrors': report['pageErrors'],
            'unexpectedRequests': report['unexpectedRequests'], 'report': str(config.output / 'results.json'),
            **({'error': report['error']} if 'error' in report else {}),
        }, indent=2))


if __name__ == '__main__':
    run()
