const { test, expect } = require('@playwright/test');

async function setup(page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let body = {};
    if (url.pathname === '/api/projects') body = [];
    if (url.pathname === '/api/state') body = { repository: null };
    await route.fulfill({ json: body });
  });
  await page.goto('/');
  await expect(page.locator('#diff-root')).toContainText('Add a project');
}

async function fixture(page, count = 4000, sparse = false) {
  await page.evaluate(({ count, sparse }) => {
    const hunks = [];
    for (let n = 1; n <= count; n += sparse ? 100 : count) {
      const size = sparse ? 8 : count;
      hunks.push({ header: `@@ -${n},${size} +${n},${size} @@`, lines: Array.from({ length: size }, (_, i) => ({ kind: 'context', oldLine: n + i, newLine: n + i, content: ` const value${n + i} = ${n + i};` })) });
    }
    state.commit = { hash: 'abcd1234', subject: 'Fixture', files: [{ oldPath: 'large.js', newPath: 'large.js', status: 'modified', hunks }] };
    state.comments = [];
    state.orphans = [];
    disposeVirtualDiff();
    state.virtualDiff = null;
    renderDiff();
  }, { count, sparse });
  await settle(page);
}

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
}

async function scroll(page, top) {
  await page.locator('.review-pane').evaluate((el, top) => { el.scrollTop = top; }, top);
  await settle(page);
}

async function visibleAnchor(page) {
  return page.evaluate(() => {
    const top = elements.reviewPane.getBoundingClientRect().top + 140;
    const row = [...document.querySelectorAll('.line-row')].find(row => row.getBoundingClientRect().top >= top);
    return { key: row.dataset.anchor, top: row.getBoundingClientRect().top };
  });
}

async function anchorTop(page, key) {
  return page.evaluate(key => [...document.querySelectorAll('.line-row')].find(row => row.dataset.anchor === key)?.getBoundingClientRect().top, key);
}

test.beforeEach(async ({ page }) => setup(page));

test('expanding deep context preserves the exact line and viewport offset', async ({ page }) => {
  await fixture(page, 8000, true);
  await scroll(page, 12000);
  const target = await page.evaluate(() => {
    const button = [...document.querySelectorAll('.expand-context')].find(el => el.getBoundingClientRect().top > 230);
    const row = nextAnchorRow(button.closest('tr'));
    return { key: row.dataset.anchor, top: row.getBoundingClientRect().top };
  });
  await page.route('**/api/commits/abcd1234?context=13', async route => {
    const commit = await page.evaluate(() => {
      const commit = structuredClone(state.commit);
      for (const hunk of commit.files[0].hunks) {
        const start = hunk.lines[0].newLine;
        if (start === 1) continue;
        const lines = Array.from({ length: 10 }, (_, i) => ({ kind: 'context', oldLine: start - 10 + i, newLine: start - 10 + i, content: ` context ${start - 10 + i}` }));
        hunk.lines.unshift(...lines);
        hunk.header = `@@ -${start - 10},18 +${start - 10},18 @@`;
      }
      return commit;
    });
    await route.fulfill({ json: commit });
  });
  await page.evaluate(async key => {
    const row = [...document.querySelectorAll('.line-row')].find(row => row.dataset.anchor === key);
    await expandContext(row.previousElementSibling.querySelector('button'));
  }, target.key);
  await settle(page);
  expect(await anchorTop(page, target.key)).toBeCloseTo(target.top, 0);
});

test('comment creation, typing, deletion and virtual scrolling retain position and focus', async ({ page }) => {
  await fixture(page);
  await scroll(page, 9000);
  const anchor = await visibleAnchor(page);
  await page.evaluate(key => addComment(JSON.parse(key).reduce((a, v, i) => ({ ...a, [['filePath', 'side', 'line', 'context'][i]]: v }), {})), anchor.key);
  await settle(page);
  expect(await anchorTop(page, anchor.key)).toBeCloseTo(anchor.top, 0);
  await page.locator('.comment-row textarea').fill('Regression feedback');
  const position = await page.locator('.review-pane').evaluate(el => el.scrollTop);
  await scroll(page, position + 500);
  await expect(page.locator('.comment-row textarea')).toBeFocused();
  const beforeDelete = await visibleAnchor(page);
  await page.locator('.delete-comment').evaluate(el => el.click());
  await settle(page);
  expect(await anchorTop(page, beforeDelete.key)).toBeCloseTo(beforeDelete.top, 0);
});

test.describe('touch review', () => {
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });

  test('a visible line comment button opens the editor on the first tap', async ({ page }) => {
    await fixture(page);
    const row = page.locator('.line-row').nth(2);
    const button = row.locator('.add-comment');
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName('Comment on new line 3');
    await button.tap();
    const editor = page.getByRole('textbox', { name: 'Comment for large.js line 3' });
    await expect(editor).toBeFocused();
    const save = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/api/comments/abcd1234'));
    await editor.fill('Review this line');
    const request = await save;
    expect(request.postDataJSON().comments).toMatchObject([
      { filePath: 'large.js', line: 3, side: 'new', body: 'Review this line' },
    ]);
  });

  test('phone portrait leaves room for code and keeps project controls in the drawer', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 740 });
    await fixture(page);
    await page.evaluate(() => {
      state.commit.subject = 'Count completed bounding box detections and extraction results';
      state.commit.body = 'Review the accuracy centre changes';
      state.commit.date = new Date().toISOString();
      const file = state.commit.files[0];
      file.newPath = 'formx/worker/handlers/logic/accuracy_center.py';
      file.hunks[0].header = '@@ -1,4000 +1,4000 @@ from common.cloud_storage.application.extraction_artifact_definition import (';
      file.hunks[0].lines[1] = { kind: 'delete', oldLine: 2, content: '-from common.models.constants import ExtractionSampleInfoKey' };
      renderCommitHeading();
      renderDiff();
    });
    const row = page.locator('.line-row').first();
    expect((await row.boundingBox()).y).toBeLessThan(260);
    await expect(row.locator('.line-number:visible')).toHaveText('1');
    await expect(page.locator('.line-row.delete .line-number:visible')).toHaveText('2');
    await expect(row.locator('.add-comment')).toBeVisible();
    const projectControl = page.getByRole('combobox', { name: 'Select project' });
    await expect(projectControl).toBeHidden();
    await page.getByRole('button', { name: 'Commits & files' }).tap();
    await expect(projectControl).toBeVisible();
    await page.getByRole('button', { name: 'Commits & files' }).tap();
    await expect(projectControl).toBeHidden();
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(projectControl).toBeVisible();
    await expect(row.locator('.line-number:visible')).toHaveCount(2);
  });

  test('phone diff zoom fits more code and keeps the same line in view', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 873 });
    await fixture(page);
    await scroll(page, 9000);
    const anchor = await page.evaluate(() => captureDiffViewport());
    const zoom = page.getByRole('slider', { name: 'Diff zoom' });
    await expect(zoom).toHaveValue('100');
    await zoom.fill('75');

    const table = page.locator('.diff-table').first();
    await expect(table).toHaveCSS('font-size', '10.5px');
    await expect(table).toHaveCSS('line-height', '17px');
    await settle(page);
    expect(await anchorTop(page, anchor.key)).toBeCloseTo(anchor.top, 0);
    await expect(page.locator('.add-comment').first()).toHaveCSS('width', '44px');

    await page.reload();
    await fixture(page);
    await expect(zoom).toHaveValue('75');
    await zoom.press('Home');
    await expect(zoom).toHaveValue('40');
    await expect(zoom).toHaveAttribute('aria-valuetext', '40%');
    await expect(table).toHaveCSS('font-size', '5.6px');
    await expect(table).toHaveCSS('line-height', '9px');
    await zoom.fill('100');
    await expect(table).toHaveCSS('font-size', '14px');

    await page.evaluate(() => localStorage.setItem('diffnote.diffZoom', '15'));
    await page.reload();
    await fixture(page);
    await expect(zoom).toHaveValue('40');
    await expect(table).toHaveCSS('font-size', '5.6px');
  });
});

test('history pagination preserves the visible card and scroll offset', async ({ page }) => {
  await page.evaluate(() => {
    state.commits = Array.from({ length: 100 }, (_, i) => ({ hash: `hash${i}`, shortHash: `${i}`, subject: `Commit ${i}`, date: new Date().toISOString(), parents: [] }));
    state.commitTotal = 200;
    state.commitTip = 'tip';
    renderCommitList();
    elements.commitList.scrollTop = 2000;
  });
  await page.route('**/api/commits?tip=**', route => route.fulfill({ json: { commits: Array.from({ length: 100 }, (_, i) => ({ hash: `next${i}`, shortHash: `${i}`, subject: `Next ${i}`, date: new Date().toISOString(), parents: [] })), total: 200 } }));
  const before = await page.locator('#commit-list').evaluate(el => el.scrollTop);
  const cardBefore = await page.locator('#commit-list').evaluate(el => {
    const card = [...el.children].find(card => card.getBoundingClientRect().top >= el.getBoundingClientRect().top);
    return { hash: card.dataset.hash, top: card.getBoundingClientRect().top };
  });
  await page.evaluate(() => loadMoreCommits());
  expect(await page.locator('#commit-list').evaluate(el => el.scrollTop)).toBe(before);
  expect(await page.locator(`[data-hash="${cardBefore.hash}"]`).evaluate(el => el.getBoundingClientRect().top)).toBe(cardBefore.top);
  await expect(page.locator('.commit-card')).toHaveCount(200);
});

test('iPad portrait leaves the viewport for the diff and opens navigation on demand', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await fixture(page);
  await page.evaluate(() => {
    const firstFile = state.commit.files[0];
    state.commit.files.push({ ...firstFile, oldPath: 'second.js', newPath: 'second.js' });
    state.files = state.commit.files.map(file => file.newPath);
    state.commits = [{ hash: state.commit.hash, subject: state.commit.subject, parents: [] }];
    state.commitTotal = 1;
    renderCommitList();
    renderFiles();
    renderDiff();
  });

  const pane = page.locator('.review-pane');
  const sidebar = page.locator('.sidebar');
  const navigation = page.getByRole('button', { name: 'Commits & files' });
  for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 1366 }]) {
    await page.setViewportSize(viewport);
    const bounds = await pane.boundingBox();
    expect(bounds.width).toBe(viewport.width);
    expect(bounds.y).toBeLessThan(140);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    const toolbar = await page.locator('.review-toolbar').boundingBox();
    expect(toolbar.y + toolbar.height).toBeLessThan(viewport.height / 4);
    await expect(sidebar).toBeHidden();
  }

  await navigation.click();
  await expect(navigation).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('navigation', { name: 'Commit history' })).toContainText('Fixture');
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();
  await expect(navigation).toBeFocused();

  await navigation.click();
  await page.getByRole('button', { name: 'second.js' }).click();
  await expect(sidebar).toBeHidden();
  const fileHeader = page.locator('.file-header').filter({ hasText: 'second.js' });
  await expect(fileHeader).toBeInViewport();
  await expect.poll(async () => {
    const header = await fileHeader.boundingBox();
    const toolbar = await page.locator('.review-toolbar').boundingBox();
    return header.y - (toolbar.y + toolbar.height);
  }).toBeGreaterThanOrEqual(-1);

  await page.setViewportSize({ width: 1366, height: 1024 });
  await expect(navigation).toBeHidden();
  await expect(sidebar).toBeVisible();
});

test('Ctrl+F opens diff search from the history filter, which still searches unloaded pages', async ({ page }) => {
  const commits = Array.from({ length: 51 }, (_, i) => ({
    hash: `hash${i}`,
    shortHash: `${i}`,
    subject: i === 50 ? 'Archived change' : `Commit ${i}`,
    date: new Date().toISOString(),
    parents: [],
  }));
  await page.route('**/api/state', route => route.fulfill({
    json: { repository: { root: '/fixture' }, branches: [{ name: 'main', current: true }] },
  }));
  await page.route('**/api/commits?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get('search').toLowerCase();
    const matches = commits.filter(commit => commit.subject.toLowerCase().includes(query));
    const offset = Number(params.get('offset'));
    return route.fulfill({ json: { commits: matches.slice(offset, offset + 50), total: matches.length, tip: 'tip' } });
  });
  await page.route('**/api/commits/*?**', route => {
    const hash = new URL(route.request().url()).pathname.split('/').pop();
    const files = [{ oldPath: 'fixture.txt', newPath: 'fixture.txt', status: 'modified', hunks: [
      { header: '@@ -1 +1 @@', lines: [{ kind: 'add', newLine: 1, content: '+fixture line' }] },
    ] }];
    return route.fulfill({ json: { ...commits.find(commit => commit.hash === hash), files } });
  });
  await page.route('**/api/viewed/**', route => route.fulfill({ json: [] }));
  await page.reload();
  const cards = page.locator('.commit-card');
  await expect(cards).toHaveCount(50);
  await expect(cards.filter({ hasText: 'Archived change' })).toHaveCount(0);

  const search = page.getByRole('searchbox', { name: 'Search commit messages' });
  await expect(page.getByRole('button', { name: 'Find in diff' })).toBeEnabled();
  await search.press('ControlOrMeta+f');
  const diffSearch = page.getByRole('searchbox', { name: 'Find in diff' });
  await expect(diffSearch).toBeFocused();
  await diffSearch.press('Escape');
  await search.fill('archived');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Archived change');
  await search.fill('unmatched');
  await expect(page.getByRole('navigation', { name: 'Commit history' })).toContainText('No matching commits');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(cards).toHaveCount(50);
});

test('diff search navigates to matching lines outside the rendered viewport', async ({ page }) => {
  await fixture(page, 4000);
  await page.evaluate(() => {
    const lines = state.commit.files[0].hunks[0].lines;
    lines[999].content = ' const nonMatch = "findXme";';
    lines[2499].content = ' const first = "Find.Me";';
    lines[3799].content = ' const second = "find.me";';
    renderDiff();
  });
  await expect(page.locator('.line-code').filter({ hasText: 'Find.Me' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Find in diff' }).click();
  const search = page.getByRole('searchbox', { name: 'Find in diff' });
  await search.fill('find.me');
  const result = page.locator('#diff-search-status');
  const match = page.locator('.diff-search-match');
  await expect(result).toHaveText('1 of 2 matching lines');
  await expect(match).toContainText('first');
  const matchTop = await match.evaluate(el => el.getBoundingClientRect().top);
  const toolbarBottom = await page.locator('.review-toolbar').evaluate(el => el.getBoundingClientRect().bottom);
  expect(matchTop).toBeGreaterThan(toolbarBottom);
  expect(matchTop).toBeLessThan(900);
  await search.press('Enter');
  await expect(result).toHaveText('2 of 2 matching lines');
  await expect(match).toContainText('second');
  await search.press('Shift+Enter');
  await expect(match).toContainText('first');
  await page.getByRole('button', { name: 'Previous matching line' }).click();
  await expect(match).toContainText('second');
  await search.fill('missing');
  await expect(result).toHaveText('No matching lines');
  await expect(match).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toBeHidden();
});

test('diff search reveals matches in viewed files and restores collapse when closed', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const file = state.commit.files[0];
    state.viewed.add(fileViewKey(file));
    renderDiff();
  });
  await expect(page.locator('.line-row')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+f');
  const search = page.getByRole('searchbox', { name: 'Find in diff' });
  await expect(search).toBeFocused();
  await search.fill('value3850 =');
  await expect(page.locator('.diff-search-match')).toContainText('value3850');
  await page.getByRole('button', { name: 'Close diff search' }).click();
  await expect(page.locator('.line-row')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Viewed' })).toBeChecked();
});

test('virtual block boundaries have no extra separators or missing source lines', async ({ page }) => {
  await fixture(page, 125);
  await scroll(page, 800);
  await page.evaluate(() => {
    const blocks = [...document.querySelectorAll('.virtual-block')];
    for (let i = 1; i < blocks.length; i++) {
      const gap = blocks[i].getBoundingClientRect().top - blocks[i - 1].getBoundingClientRect().bottom;
      if (gap !== 0) throw new Error(`Unexpected separator gap: ${gap}`);
    }
    const lines = [...document.querySelectorAll('.line-row')].map(row => JSON.parse(row.dataset.anchor)[2]);
    for (let i = 1; i < lines.length; i++) if (lines[i] !== lines[i - 1] + 1) throw new Error('Missing or duplicated line');
    if (document.querySelectorAll('.hunk-row').length > 1) throw new Error('Extra hunk separators');
  });
});

test('large diffs keep DOM, observers and retained heap bounded across repeated scrolling', async ({ page }) => {
  await fixture(page, 100000);
  const session = await page.context().newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage');
  const before = await session.send('Memory.getDOMCounters');
  const heapBefore = (await session.send('Runtime.getHeapUsage')).usedSize;
  for (let i = 0; i < 70; i++) {
    await scroll(page, (i % 35) * 14000);
    expect(await page.locator('.line-row').count()).toBeLessThan(250);
  }
  await scroll(page, 0);
  await session.send('HeapProfiler.collectGarbage');
  const after = await session.send('Memory.getDOMCounters');
  const heapAfter = (await session.send('Runtime.getHeapUsage')).usedSize;
  console.log(JSON.stringify({ before, after, heapBefore, heapAfter }));
  expect(after.nodes - before.nodes).toBeLessThan(5000);
  expect(heapAfter - heapBefore).toBeLessThan(12 * 1024 * 1024);
});

test('rerenders disconnect old observers and do not retain old commits', async ({ page }) => {
  await page.evaluate(() => {
    const NativeObserver = ResizeObserver;
    window.observedTargets = new Set();
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback) { super(callback); this.targets = new Set(); }
      observe(target) { this.targets.add(target); observedTargets.add(target); super.observe(target); }
      unobserve(target) { this.targets.delete(target); observedTargets.delete(target); super.unobserve(target); }
      disconnect() { for (const target of this.targets) observedTargets.delete(target); this.targets.clear(); super.disconnect(); }
    };
  });
  await fixture(page, 100000);
  for (let i = 0; i < 15; i++) {
    await scroll(page, i * 15000);
    await page.evaluate(() => renderDiff());
    await settle(page);
    expect(await page.evaluate(() => observedTargets.size)).toBe(await page.locator('.virtual-block').count());
  }
  await fixture(page, 100);
  expect(await page.evaluate(() => observedTargets.size)).toBe(await page.locator('.virtual-block').count());
});

test('wrapped lines and resizing a comment do not move the source anchor', async ({ page }) => {
  await fixture(page, 2000);
  await page.evaluate(() => {
    for (const line of state.commit.files[0].hunks[0].lines) line.content = ` const value = "${'long source text '.repeat(15)}";`;
    renderDiff();
  });
  await scroll(page, 16000);
  const anchor = await visibleAnchor(page);
  await page.evaluate(key => {
    const [filePath, side, line, context] = JSON.parse(key);
    addComment({ filePath, side, line, context });
  }, anchor.key);
  await settle(page);
  expect(await anchorTop(page, anchor.key)).toBeCloseTo(anchor.top, 0);
  await page.locator('.comment-row textarea').evaluate(el => { el.style.height = '260px'; });
  await settle(page);
  expect(await anchorTop(page, anchor.key)).toBeCloseTo(anchor.top, 0);
  await expect(page.locator('.comment-row textarea')).toBeFocused();
});
