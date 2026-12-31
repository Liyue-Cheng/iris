// Real renderer → FrontCPU → IPC → filesystem coverage, in an isolated project.
const { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } = require('node:fs');
const { join, dirname } = require('node:path');
const assert = require('node:assert/strict');

exports.prepare = (profile) => {
  const projectRoot = join(profile, 'project');
  const old = '.iris/default/issue/2026-10-01-old.md';
  const next = '.iris/default/issue/2026-10-01-New-title.md';
  const put = (path, text) => { mkdirSync(dirname(join(projectRoot, path)), { recursive: true }); writeFileSync(join(projectRoot, path), text); };
  put(old, '---\ntitle: New title\nstatus: Todo\n---\n![asset](./2026-10-01-old.assets/picture.svg)\n');
  put(old.replace('.md', '.assets/picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>');
  put('.iris/peer/status/reader.md', `---\ntitle: reader\nstatus: Active\n---\n${old}\n`);
  put('.iris/default/status/second.md', '---\ntitle: Other title\nstatus: Active\n---\nKeep this filename.\n');
  put('.iris/default/issue/2026-12-09-untitled-2.md', '---\ntitle: untitled\nstatus: Todo\n---\n');
  return { projectRoot, old, next };
};

exports.verify = async (contents, fixture) => {
  {
    // Present only this isolated test window, transparent and offscreen, so
    // Chromium paints frames and emits real cursor updates during mouse tests.
    const window = require('electron').BrowserWindow.fromWebContents(contents);
    window.setSkipTaskbar(true);
    window.setOpacity(0);
    window.setPosition(-15000, -15000);
    window.showInactive();
    contents.setBackgroundThrottling(false);
  }
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const waitFor = async (check, label) => {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const text = await evaluate(() => document.body.innerText.slice(-6000));
    throw new Error(`Timed out: ${label}\n${text}`);
  };
  await waitFor(() => evaluate(() => !!document.querySelector('button[aria-label*="filenames"],button[aria-label="整理文件名与引用"]')), 'maintenance entry');
  await evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await waitFor(() => evaluate(() => !document.querySelector('[role="dialog"]')), 'startup dialog dismissal');
  // Empty title is a complete submission, and its placeholder matches persisted locale.
  await evaluate(() => {
    const button = [...document.querySelectorAll('button[aria-label]')].find((b) => /^(New|新建).*issue/i.test(b.getAttribute('aria-label')));
    if (!button) throw new Error('New issue button missing');
    button.click();
  });
  await waitFor(() => evaluate(() => !!document.querySelector('[role="dialog"] input[placeholder="untitled"], [role="dialog"] input[placeholder="未命名"]')), 'empty title input');
  const placeholder = await evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const input = dialog.querySelector('input');
    const button = [...dialog.querySelectorAll('button')].find((b) => /^(Create|创建)$/.test(b.textContent.trim()));
    if (input.value !== '' || !button || button.disabled) throw new Error('Empty title cannot be submitted');
    const placeholder = input.placeholder;
    button.click();
    return placeholder;
  });
  await waitFor(() => evaluate(() => !document.querySelector('[role="dialog"]')), 'empty title created');
  const created = readdirSync(join(fixture.projectRoot, '.iris/default/issue')).filter((f) => f.endsWith('.md') && f.includes(placeholder) && f !== '2026-12-09-untitled-2.md');
  assert.equal(created.length, 1);
  assert.match(readFileSync(join(fixture.projectRoot, '.iris/default/issue', created[0]), 'utf8'), new RegExp(`title: ${placeholder}`));
  // Select the document before renaming; editor/navigation must follow the receipt.
  await evaluate((path) => document.querySelector(`button[aria-label="${path}"]`).click(), fixture.old);
  await evaluate(() => document.querySelector('button[aria-label*="filenames"],button[aria-label="整理文件名与引用"]').click());
  await waitFor(() => evaluate((path) => !!document.querySelector(`input[aria-label="${path}"]`), fixture.old), 'rename preview');

  // jsdom cannot compute inline-flex baselines. Check actual Chromium geometry:
  // the box, its table row, and the centered dialog must all stay put when the
  // check/dash is replaced, inputs are disabled, or the reference count is zero.
  await waitFor(() => evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return dialog && !dialog.getAnimations().some((animation) => animation.playState === 'running');
  }), 'dialog entrance animation');
  await evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const measure = (source = 'snapshot') => {
      const rect = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const table = dialog.querySelector('table');
      const boxes = [...table.querySelectorAll('input[type="checkbox"]')];
      const metrics = {
        dialog: rect(dialog),
        title: rect(dialog.querySelector('h2')),
        table: rect(table),
        footer: rect([...dialog.querySelectorAll('button')].find((button) => /^(Apply|应用)/.test(button.textContent.trim())).parentElement),
      };
      boxes.forEach((box, index) => {
        const label = box.closest('label');
        metrics[`label${index}`] = rect(label);
        metrics[`input${index}`] = rect(box);
        metrics[`box${index}`] = rect(label.querySelector('[aria-hidden]'));
        metrics[`cell${index}`] = rect(box.closest('td,th'));
        metrics[`row${index}`] = rect(box.closest('tr'));
      });
      [...table.querySelectorAll('th,td')].forEach((cell, index) => { metrics[`tableCell${index}`] = rect(cell); });
      // Read the cursor of the actual hit target, including near the border:
      // an invisible native input can override its label's cursor.
      const cursors = boxes.flatMap((box, index) => {
        const { x, y, width, height } = box.getBoundingClientRect();
        return [1, width / 2, width - 1].flatMap((dx) => [1, height / 2, height - 1].map((dy) => {
          const target = document.elementFromPoint(x + dx, y + dy);
          return { index, point: `${dx},${dy}`, disabled: box.disabled, inputHit: target === box,
            cursor: target ? getComputedStyle(target).cursor : null };
        }));
      });
      const checkboxStates = boxes.map((box) => ({ checked: box.checked, mixed: box.indeterminate, disabled: box.disabled,
        opacity: getComputedStyle(box.closest('label').querySelector('[aria-hidden]')).opacity }));
      return { source, metrics, busy: boxes.some((box) => box.disabled), cursors, checkboxStates };
    };
    window.__irisFilenameGeometry = { measure, samples: [], lifecycle: null,
      beginSelection: () => { window.__irisFilenameGeometry.lifecycle = { before: measure(), samples: [] }; } };
    const sample = (source) => {
      const probe = window.__irisFilenameGeometry;
      const next = measure(source);
      if (probe.recording) probe.samples.push(next);
      if (probe.lifecycle) probe.lifecycle.samples.push(next);
    };
    const observer = new MutationObserver(() => sample('mutation'));
    observer.observe(dialog, { subtree: true, attributes: true, childList: true, characterData: true });
    window.__irisFilenameGeometry.observer = observer;
    const frame = () => {
      sample('frame');
      window.__irisFilenameGeometry.frame = requestAnimationFrame(frame);
    };
    window.__irisFilenameGeometry.frame = requestAnimationFrame(frame);
  });
  const geometry = [];
  const layoutFailures = [];
  const cursorFailures = [];
  const cursorValues = new Set();
  let cursorPoints = 0;
  let disabledCursorPoints = 0;
  const assertSelection = async (count, mixed) => {
    await waitFor(() => evaluate((count, mixed) => {
      const boxes = [...document.querySelectorAll('[role="dialog"] table input[type="checkbox"]')];
      return document.querySelector('[role="dialog"]').getAttribute('aria-busy') !== 'true' &&
        boxes.length === 3 && boxes.every((box) => !box.disabled) &&
        boxes.slice(1).filter((box) => box.checked).length === count && boxes[0].indeterminate === mixed;
    }, count, mixed), `selection ${count}, mixed ${mixed}`);
  };
  const selectionLifecycles = [];
  const checkLayout = async (zoom, state, baseline) => {
    const { snapshots, lifecycle } = await evaluate(() => {
      const probe = window.__irisFilenameGeometry;
      const snapshots = [...probe.samples, probe.measure()];
      const lifecycle = probe.lifecycle;
      probe.samples = [];
      probe.lifecycle = null;
      return { snapshots, lifecycle };
    });
    const last = snapshots.at(-1);
    if (lifecycle) {
      const signature = (sample) => JSON.stringify(sample.checkboxStates.map(({ checked, mixed }) => [checked, mixed]));
      const before = signature(lifecycle.before);
      const after = signature(last);
      const samples = [...lifecycle.samples, last];
      const disabled = (sample) => sample.checkboxStates.every((box) => box.disabled && box.opacity === '0.4');
      const enabled = (sample) => sample.checkboxStates.every((box) => !box.disabled && box.opacity === '1');
      const busyAt = samples.findIndex(disabled);
      const committedAt = samples.findIndex((sample) => disabled(sample) && signature(sample) === after);
      const paintedAt = samples.findIndex((sample, index) => index >= committedAt && sample.source === 'frame' && disabled(sample) && signature(sample) === after);
      const releasedAt = samples.findIndex((sample, index) => index > busyAt && enabled(sample));
      selectionLifecycles.push({ zoom, state, busyAt, committedAt, paintedAt, releasedAt });
      if (busyAt < 0 || signature(samples[busyAt]) !== before) layoutFailures.push(`${zoom}/${state}: must disable all boxes while retaining the old selection`);
      if (before !== after && (committedAt < busyAt || paintedAt < committedAt || releasedAt <= paintedAt)) {
        layoutFailures.push(`${zoom}/${state}: new selection must paint while disabled before unlocking: ${JSON.stringify(selectionLifecycles.at(-1))}`);
      }
      if (samples.slice(Math.max(0, busyAt)).some((sample) => !disabled(sample) && (!enabled(sample) || signature(sample) !== after))) {
        layoutFailures.push(`${zoom}/${state}: observed a stale enabled selection or partially disabled checkboxes`);
      }
      if (committedAt >= 0 && samples.slice(committedAt).some((sample) => signature(sample) !== after)) {
        layoutFailures.push(`${zoom}/${state}: selection reverted after the new value was committed`);
      }
    }
    for (const index of [0, 1, 2]) {
      const input = last.metrics[`input${index}`];
      const label = last.metrics[`label${index}`];
      // At 80% zoom Chromium reports 15.996 CSS px on Retina. Allow one
      // layout unit of rounding, but still require exact input/label overlap.
      if (Math.abs(input.width - 16) > 1 / 64 || Math.abs(input.height - 16) > 1 / 64 || Object.keys(input).some((key) => input[key] !== label[key])) {
        layoutFailures.push(`${zoom}/${state} input${index} must cover its 16×16 label: ${JSON.stringify(input)}`);
      }
    }
    geometry.push({ zoom, state, box: last.metrics.box0, rowHeights: [0, 1, 2].map((i) => last.metrics[`row${i}`].height),
      dialog: last.metrics.dialog, busySamples: snapshots.filter((sample) => sample.busy).length });
    if (process.env.IRIS_SMOKE_SCREENSHOTS && zoom === 1 && ['checked', 'unchecked'].includes(state)) {
      await evaluate(() => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Screenshot paint deadline exceeded')), 2000);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); resolve(); }));
      }));
      mkdirSync(process.env.IRIS_SMOKE_SCREENSHOTS, { recursive: true });
      writeFileSync(join(process.env.IRIS_SMOKE_SCREENSHOTS, `${state}.png`), (await contents.capturePage()).toPNG());
    }
    for (const snapshot of snapshots) {
      for (const hit of snapshot.cursors) {
        cursorPoints += 1;
        if (hit.disabled) disabledCursorPoints += 1;
        cursorValues.add(`${hit.disabled ? 'disabled' : 'enabled'}:${hit.cursor}`);
        const expected = hit.disabled ? 'not-allowed' : 'pointer';
        if (!hit.inputHit || hit.cursor !== expected) {
          cursorFailures.push(`${zoom}/${state} checkbox${hit.index}@${hit.point} ${hit.disabled ? 'disabled' : 'enabled'}: hit=${hit.inputHit}, cursor=${hit.cursor}, expected=${expected}`);
        }
      }
      for (const [element, before] of Object.entries(baseline.metrics)) {
        for (const dimension of ['x', 'y', 'width', 'height']) {
          const delta = snapshot.metrics[element][dimension] - before[dimension];
          if (Math.abs(delta) > 0.1) {
            layoutFailures.push(`${zoom}/${state}${snapshot.busy ? '/busy' : ''} ${element}.${dimension}: ${before[dimension]} → ${snapshot.metrics[element][dimension]}`);
          }
        }
      }
    }
  };
  const clickBox = (selector) => evaluate((selector) => {
    window.__irisFilenameGeometry?.beginSelection();
    document.querySelector(selector).click();
  }, selector);
  const allSelector = '[role="dialog"] thead input[type="checkbox"]';
  const secondSelector = 'input[aria-label=".iris/default/status/second.md"]';
  // Native mouse lifecycle: computed CSS alone cannot detect a stale cursor.
  const nativeCursors = [];
  const cursorListener = (_event, type) => nativeCursors.push(type);
  contents.on('cursor-changed', cursorListener);
  const nativeBaseline = await evaluate(() => {
    const probe = window.__irisFilenameGeometry;
    probe.samples = [];
    probe.recording = true;
    return probe.measure();
  });
  const points = await evaluate((selector) => {
    const input = document.querySelector(selector);
    const box = input.getBoundingClientRect();
    const dialog = input.closest('[role="dialog"]').getBoundingClientRect();
    return { box: { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) },
      gap: { x: Math.round(dialog.right - 70), y: Math.round(dialog.top + 100) } };
  }, secondSelector);
  contents.sendInputEvent({ type: 'mouseMove', ...points.gap });
  await waitFor(async () => nativeCursors.at(-1) === 'pointer', 'native arrow outside checkbox');
  contents.sendInputEvent({ type: 'mouseMove', ...points.box });
  await waitFor(async () => nativeCursors.at(-1) === 'hand', 'native hand over checkbox');
  await evaluate(() => window.__irisFilenameGeometry.beginSelection());
  contents.sendInputEvent({ type: 'mouseDown', ...points.box, button: 'left', clickCount: 1 });
  contents.sendInputEvent({ type: 'mouseUp', ...points.box, button: 'left', clickCount: 1 });
  contents.sendInputEvent({ type: 'mouseMove', x: points.box.x + 1, y: points.box.y });
  const immediate = await evaluate((selector) => {
    const input = document.querySelector(selector);
    // A disabled native click must be ignored while this selection is pending.
    document.querySelector('[role="dialog"] thead input[type="checkbox"]').click();
    return { checked: input.checked, disabled: input.disabled };
  }, secondSelector);
  // The backend can finish before this cross-process query returns; the
  // recorded first disabled mutation below verifies that the old value stayed.
  if (!immediate.disabled) layoutFailures.push(`native mouse click must immediately lock selection: ${JSON.stringify(immediate)}`);
  await assertSelection(1, true);
  contents.sendInputEvent({ type: 'mouseMove', ...points.box });
  await waitFor(async () => nativeCursors.at(-1) === 'hand', 'native hand after selection finishes');
  contents.sendInputEvent({ type: 'mouseMove', ...points.gap });
  await waitFor(async () => nativeCursors.at(-1) === 'pointer', 'native arrow after checkbox click and exit');
  contents.sendInputEvent({ type: 'mouseLeave', ...points.gap });
  contents.removeListener('cursor-changed', cursorListener);
  console.log('[smoke] native checkbox mouse ' + JSON.stringify({ immediate, cursors: nativeCursors }));
  if (!nativeCursors.includes('not-allowed')) layoutFailures.push('Native cursor must show not-allowed while selection is locked');
  await checkLayout(1, 'native-mouse', nativeBaseline);
  await clickBox(secondSelector);
  await assertSelection(2, false);
  // Leave during the disabled interval, then keep the mouse still across
  // unlock. Moving only after unlock misses delayed Chromium cursor updates.
  const exitCursors = [];
  const exitCursorListener = (_event, cursor) => exitCursors.push({ at: Date.now(), cursor });
  contents.on('cursor-changed', exitCursorListener);
  const exitPoint = await evaluate((selector) => {
    const input = document.querySelector(selector);
    const rect = input.getBoundingClientRect();
    const point = { x: Math.round(rect.right + 6), y: Math.round(rect.y + rect.height / 2) };
    const events = [];
    const unlocks = [];
    let wasDisabled = input.disabled;
    const movement = (event) => {
      if (event.clientX === point.x && event.clientY === point.y) events.push({
        at: Date.now(), type: event.type, disabled: input.disabled, target: event.target.tagName,
      });
    };
    const observer = new MutationObserver(() => {
      if (wasDisabled && !input.disabled) unlocks.push(Date.now());
      wasDisabled = input.disabled;
    });
    observer.observe(input, { attributes: true, attributeFilter: ['disabled'] });
    document.addEventListener('pointermove', movement, true);
    document.addEventListener('mousemove', movement, true);
    window.__irisBusyExit = { stop: () => {
      observer.disconnect();
      document.removeEventListener('pointermove', movement, true);
      document.removeEventListener('mousemove', movement, true);
      return { events, unlocks };
    } };
    return point;
  }, secondSelector);
  contents.sendInputEvent({ type: 'mouseMove', ...points.box });
  await waitFor(async () => exitCursors.at(-1)?.cursor === 'hand', 'native hand before busy exit');
  await evaluate(() => window.__irisFilenameGeometry.beginSelection());
  // Queue the outside move without awaiting main-process work: it must arrive
  // while disabled, even when recomputing this small fixture finishes quickly.
  contents.sendInputEvent({ type: 'mouseDown', ...points.box, button: 'left', clickCount: 1 });
  contents.sendInputEvent({ type: 'mouseUp', ...points.box, button: 'left', clickCount: 1 });
  contents.sendInputEvent({ type: 'mouseMove', ...exitPoint });
  await assertSelection(1, true);
  await evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const exitEvents = await evaluate(() => {
    const result = window.__irisBusyExit.stop();
    delete window.__irisBusyExit;
    return result;
  });
  contents.removeListener('cursor-changed', exitCursorListener);
  const outsideWhileDisabled = exitEvents.events.find((event) => event.type === 'pointermove' && event.disabled && event.target !== 'INPUT');
  const arrowIndex = exitCursors.findIndex((event) => event.cursor === 'pointer');
  console.log('[smoke] native busy exit ' + JSON.stringify({ ...exitEvents, cursors: exitCursors }));
  assert.ok(outsideWhileDisabled, 'Outside pointer movement must actually occur while the checkbox is disabled');
  assert.ok(exitEvents.unlocks.length === 1 && arrowIndex >= 0 && exitCursors[arrowIndex].at <= exitEvents.unlocks[0],
    'The native arrow must return before selection unlocks');
  assert.ok(exitCursors.slice(arrowIndex + 1).every((event) => event.cursor === 'pointer'),
    'A stationary outside pointer must not flash hand/not-allowed when selection unlocks');
  await checkLayout(1, 'native-busy-exit', nativeBaseline);
  await clickBox(secondSelector);
  await assertSelection(2, false);
  for (const zoom of [1, 0.8, 1.25]) {
    contents.setZoomFactor(zoom);
    await assertSelection(2, false);
    const baseline = await evaluate(() => {
      const probe = window.__irisFilenameGeometry;
      probe.samples = [];
      probe.recording = true;
      return probe.measure();
    });
    await checkLayout(zoom, 'checked', baseline);
    await clickBox(secondSelector);
    await assertSelection(1, true);
    await checkLayout(zoom, 'mixed', baseline);
    // An indeterminate native input becomes checked when activated.
    await clickBox(allSelector);
    await assertSelection(2, false);
    await checkLayout(zoom, 'mixed-to-checked', baseline);
    await clickBox(allSelector);
    await assertSelection(0, false);
    await checkLayout(zoom, 'unchecked', baseline);
    await clickBox(allSelector);
    await assertSelection(2, false);
    await checkLayout(zoom, 'rechecked', baseline);
    await evaluate(() => { window.__irisFilenameGeometry.recording = false; });
  }
  contents.setZoomFactor(1);
  const refreshBaseline = await evaluate(() => {
    const probe = window.__irisFilenameGeometry;
    probe.samples = [];
    probe.lifecycle = null;
    probe.recording = true;
    return probe.measure();
  });
  await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
    .find((button) => /^(Refresh preview|刷新预览)$/.test(button.textContent.trim())).click());
  await assertSelection(2, false);
  await checkLayout(1, 'manual-refresh', refreshBaseline);
  await evaluate(() => {
    window.__irisFilenameGeometry.observer.disconnect();
    cancelAnimationFrame(window.__irisFilenameGeometry.frame);
    delete window.__irisFilenameGeometry;
  });
  console.log('[smoke] checkbox geometry ' + JSON.stringify(geometry));
  console.log('[smoke] checkbox selection lifecycle ' + JSON.stringify(selectionLifecycles));
  assert.equal(layoutFailures.length, 0, `Checkbox layout or selection feedback regressed:\n${[...new Set(layoutFailures)].slice(0, 30).join('\n')}`);
  console.log('[smoke] checkbox cursors ' + JSON.stringify({ values: [...cursorValues], points: cursorPoints, disabledPoints: disabledCursorPoints }));
  assert.ok(disabledCursorPoints > 0, 'Busy checkbox cursor must be sampled');
  assert.equal(cursorFailures.length, 0, `Checkbox pointer feedback is incorrect:\n${[...new Set(cursorFailures)].slice(0, 12).join('\n')}`);

  // Exercise native keyboard activation and pointer hit testing as well as DOM
  // click(). A 1px sr-only peer cannot supply hover over the visible box.
  const primaryBorder = await evaluate(() => {
    const input = document.querySelector('[role="dialog"] thead input[type="checkbox"]');
    input.focus();
    return getComputedStyle(input.closest('label').querySelector('[aria-hidden]')).borderColor;
  });
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
  await assertSelection(0, false);
  const pointer = await evaluate((selector) => {
    const input = document.querySelector(selector);
    const { x, y, width, height } = input.getBoundingClientRect();
    const point = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    if (document.elementFromPoint(point.x, point.y) !== input) throw new Error('Checkbox input does not receive pointer hits');
    return point;
  }, secondSelector);
  contents.sendInputEvent({ type: 'mouseMove', ...pointer });
  await waitFor(() => evaluate((selector, expected) => {
    const input = document.querySelector(selector);
    return input.matches(':hover') && getComputedStyle(input.closest('label').querySelector('[aria-hidden]')).borderColor === expected;
  }, secondSelector, primaryBorder), 'unchecked checkbox hover border');
  await clickBox(allSelector);
  await assertSelection(2, false);

  await evaluate(() => document.querySelector('input[aria-label=".iris/default/status/second.md"]').click());
  await assertSelection(1, true);
  // An external writer adds an inbound link after preview. Applying must fail
  // before moving anything, and refreshing must retain the unchecked second row.
  const lateReader = '.iris/peer/status/late-reader.md';
  const lateContent = `---\ntitle: late-reader\nstatus: Active\n---\n${fixture.old}\n`;
  writeFileSync(join(fixture.projectRoot, lateReader), lateContent);
  await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
    .find((button) => /^(Apply 1 changes|应用 1 项变更)$/.test(button.textContent.trim())).click());
  await waitFor(() => evaluate(() => /Files changed.*Refresh the preview|文件已变化.*刷新预览/.test(
    document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? '')), 'stale preview rejection');
  assert.ok(existsSync(join(fixture.projectRoot, fixture.old)));
  assert.ok(!existsSync(join(fixture.projectRoot, fixture.next)));
  assert.ok(existsSync(join(fixture.projectRoot, fixture.old.replace('.md', '.assets/picture.svg'))));
  assert.equal(readFileSync(join(fixture.projectRoot, lateReader), 'utf8'), lateContent);
  assert.equal(await evaluate((path) => {
    const dialog = document.querySelector('[role="dialog"]');
    const input = dialog.querySelector(`input[aria-label="${path}"]`);
    const apply = [...dialog.querySelectorAll('button')].find((button) => /^(Apply|应用)/.test(button.textContent.trim()));
    return input.checked && input.disabled && apply.disabled;
  }, fixture.old), true);
  await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
    .find((button) => /^(Refresh preview|刷新预览)$/.test(button.textContent.trim())).click());
  await assertSelection(1, true);
  assert.equal(await evaluate(() => document.querySelector('[role="dialog"] [role="alert"]') === null), true);
  await evaluate(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find((b) => /^(Apply 1 changes|应用 1 项变更)$/.test(b.textContent.trim()));
    if (!button || button.disabled) throw new Error('Apply button missing');
    button.click();
  });
  await waitFor(() => evaluate(() => /Renamed 1 documents|改名 1 篇文档/.test(document.body.innerText)), 'apply receipt');
  assert.ok(existsSync(join(fixture.projectRoot, fixture.next)));
  assert.ok(!existsSync(join(fixture.projectRoot, fixture.old)));
  assert.ok(existsSync(join(fixture.projectRoot, fixture.next.replace('.md', '.assets/picture.svg'))));
  assert.match(readFileSync(join(fixture.projectRoot, '.iris/peer/status/reader.md'), 'utf8'), /New-title\.md/);
  assert.match(readFileSync(join(fixture.projectRoot, lateReader), 'utf8'), /New-title\.md/);
  assert.ok(existsSync(join(fixture.projectRoot, '.iris/default/status/second.md')));
  await evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await waitFor(() => evaluate((path) => {
    const row = document.querySelector(`button[aria-label="${path}"]`);
    return row?.className.includes('bg-accent');
  }, fixture.next), 'navigation follows renamed document');
  await evaluate(() => document.querySelector('svg.lucide-cog').closest('button').click());
  await waitFor(() => evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => /^(Maintenance|维护)$/.test(b.textContent.trim()))), 'maintenance settings category');
  await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => /^(Maintenance|维护)$/.test(b.textContent.trim())).click());
  await waitFor(() => evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
    .some(b => /^(Preview changes|预览改动)$/.test(b.textContent.trim()))), 'maintenance preview action');
  await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
    .find(b => /^(Preview changes|预览改动)$/.test(b.textContent.trim())).click());
  await waitFor(() => evaluate(() => !!document.querySelector('input[aria-label=".iris/default/status/second.md"]')), 'shared dialog from settings');
  assert.equal(await evaluate((path) => !!document.querySelector(`input[aria-label="${path}"]`), fixture.next), false);
  return { emptyTitle: placeholder, checkboxLayoutStates: geometry.length, checkboxKeyboardAndHover: true, renamed: 1, uncheckedPreserved: true, stalePreviewRejected: true, refreshRetainedSelection: true, newReferenceRewritten: true, crossWorkspaceReference: true, companionMoved: true, navigationFollowed: true, settingsEntry: true };
};
