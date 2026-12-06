const defaultSettings = {
  font: "github",
  fontSize: 14,
  lineHeight: 22,
  theme: "system",
  wrapLines: true,
  sidebarWidth: 330,
  commitListHeight: 360,
  contextLines: 3,
  collapseViewed: true,
};

const virtualBlockLines = 25;
const virtualOverscan = 800;
const maxHighlightedLineLength = 2_000;
const workingID = "working";
const diffZoomKey = "diffnote.diffZoom";

const state = {
  repository: null,
  projectID: "",
  projects: [],
  branches: [],
  commits: [],
  commitTotal: 0,
  loadingMoreCommits: false,
  commitTip: "",
  commit: null,
  hasWorkingChanges: false,
  files: [],
  fileSearch: "",
  diffSearch: "",
  diffZoom: 100,
  diffMatchIndex: 0,
  comments: [],
  orphans: [],
  selectedRef: "",
  branchSource: "local",
  commitSearch: "",
  loadedRef: "",
  loadSequence: 0,
  historySequence: 0,
  pendingSave: null,
  activeSave: null,
  viewedSaveChains: new Map(),
  saveLoop: null,
  revisions: new Map(),
  bases: new Map(),
  contextLines: 3,
  virtualDiff: null,
  dirty: false,
  saveGeneration: 0,
  viewed: new Set(),
  settings: { ...defaultSettings },
  pathRequestGeneration: 0,
};

const elements = {
  repoName: document.querySelector("#repo-name"),
  projectSelect: document.querySelector("#project-select"),
  addProject: document.querySelector("#add-project"),
  branchSource: document.querySelector("#branch-source"),
  branchSearch: document.querySelector("#branch-search"),
  branchSelect: document.querySelector("#branch-select"),
  commitSearch: document.querySelector("#commit-search"),
  commitCount: document.querySelector("#commit-count"),
  commitList: document.querySelector("#commit-list"),
  fileSearch: document.querySelector("#file-search"),
  fileCount: document.querySelector("#file-count"),
  fileList: document.querySelector("#file-list"),
  projectControls: document.querySelector(".project-controls"),
  sidebar: document.querySelector("#review-sidebar"),
  sidebarToggle: document.querySelector("#toggle-sidebar"),
  sidebarBackdrop: document.querySelector("#sidebar-backdrop"),
  commitFileResizer: document.querySelector("#commit-file-resizer"),
  reviewPane: document.querySelector(".review-pane"),
  reviewToolbar: document.querySelector(".review-toolbar"),
  commitHeading: document.querySelector("#commit-heading"),
  copyReview: document.querySelector("#copy-review"),
  diffZoom: document.querySelector("#diff-zoom"),
  diffZoomValue: document.querySelector("#diff-zoom-value"),
  openDiffSearch: document.querySelector("#open-diff-search"),
  diffSearchForm: document.querySelector("#diff-search"),
  diffSearchInput: document.querySelector("#diff-search-input"),
  diffSearchStatus: document.querySelector("#diff-search-status"),
  previousDiffMatch: document.querySelector("#previous-diff-match"),
  nextDiffMatch: document.querySelector("#next-diff-match"),
  closeDiffSearch: document.querySelector("#close-diff-search"),
  saveStatus: document.querySelector("#save-status"),
  statusBanner: document.querySelector("#status-banner"),
  diffRoot: document.querySelector("#diff-root"),
  toast: document.querySelector("#toast"),
  openSettings: document.querySelector("#open-settings"),
  settingsDialog: document.querySelector("#settings-dialog"),
  settingsForm: document.querySelector("#settings-form"),
  resetSettings: document.querySelector("#reset-settings"),
  projectDialog: document.querySelector("#project-dialog"),
  projectForm: document.querySelector("#project-form"),
  projectPathSuggestions: document.querySelector("#project-path-suggestions"),
};

async function api(path, options = {}) {
  if (state.projectID && (/^\/api\/(commits|comments|viewed)/).test(path)) {
    options.headers = new Headers(options.headers || {});
    if (!options.headers.has("X-DiffNote-Project")) options.headers.set("X-DiffNote-Project", state.projectID);
  }
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      message = body.error || message;
    } catch (_) {
      // Keep the HTTP status when the response is not JSON.
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

async function initialize() {
  try {
    const savedZoom = Number(localStorage.getItem(diffZoomKey));
    if (Number.isInteger(savedZoom) && savedZoom > 0) elements.diffZoom.valueAsNumber = savedZoom;
  } catch (_) {
    // The default remains available when browser storage is blocked.
  }
  state.diffZoom = elements.diffZoom.valueAsNumber;
  updateDiffZoomValue();
  try {
    const [data, settings, projects] = await Promise.all([api("/api/state"), api("/api/settings"), api("/api/projects")]);
    state.settings = { ...defaultSettings, ...settings };
    applySettings();
    state.repository = data.repository;
    state.projectID = data.projectId || "";
    state.projects = projects || [];
    state.branches = data.branches || [];
    elements.repoName.textContent = state.repository?.root || "No project selected";
    renderProjects();
    if (!state.repository) {
      elements.branchSource.disabled = true;
      elements.branchSearch.disabled = true;
      elements.branchSelect.disabled = true;
      elements.commitList.replaceChildren(emptyState("No project", "Add a local Git repository to begin reviewing."));
      elements.diffRoot.replaceChildren(emptyState("Add a project", "Use the + button in the Project section."));
      return;
    }

    const current = state.branches.find((branch) => branch.current);
    state.selectedRef = current?.name || state.branches[0]?.name || "HEAD";
    state.branchSource = branchSourceFor(state.selectedRef);
    elements.commitSearch.disabled = false;
    renderBranches();
    await loadCommits();
  } catch (error) {
    showFatal(error);
  }
}

function renderProjects() {
  elements.projectSelect.replaceChildren();
  if (!state.projects.length) {
    elements.projectSelect.append(option("", "No projects"));
    elements.projectSelect.disabled = true;
    return;
  }
  elements.projectSelect.disabled = false;
  for (const project of state.projects) {
    elements.projectSelect.append(option(project.path, project.name));
    if (project.selected) elements.projectSelect.value = project.path;
  }
}

function renderBranches() {
  elements.branchSource.replaceChildren(option("local", "Local"));
  if (state.branches.length === 0) {
    elements.branchSelect.replaceChildren(option("HEAD", "HEAD"));
    return;
  }

  const remotes = new Set();
  for (const branch of state.branches) {
    if (branch.remote) remotes.add(branch.remoteName);
  }
  for (const remote of [...remotes].sort()) elements.branchSource.append(option(remote, remote));
  elements.branchSource.value = state.branchSource;
  elements.branchSearch.value = "";
  renderBranchOptions();
}

function renderBranchOptions() {
  elements.branchSelect.replaceChildren();
  const query = elements.branchSearch.value.trim().toLowerCase();
  const branches = branchesForSource(state.branchSource).filter((branch) =>
    branchDisplayName(branch.name, state.branchSource).toLowerCase().includes(query));
  for (const branch of branches) {
    const display = branchDisplayName(branch.name, state.branchSource);
    elements.branchSelect.append(option(branch.name, display));
  }
  if (branches.some((branch) => branch.name === state.selectedRef)) {
    elements.branchSelect.value = state.selectedRef;
  } else {
    const placeholder = option("", branches.length ? "Select branch..." : "No matching branches");
    placeholder.disabled = true;
    placeholder.selected = true;
    elements.branchSelect.prepend(placeholder);
  }
  elements.branchSelect.disabled = branches.length === 0;
}

function branchesForSource(source) {
  return state.branches.filter((branch) => source === "local" ? !branch.remote : branch.remoteName === source);
}

function branchSourceFor(name) {
  const branch = state.branches.find((item) => item.name === name);
  return branch?.remote ? branch.remoteName : "local";
}

function branchDisplayName(name, source) {
  return source === "local" ? name : name.slice(source.length + 1);
}

function option(value, label) {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = label;
  return item;
}

async function loadCommits() {
  try {
    await flushPendingSave(false);
  } catch (_) {
    return false;
  }
  const sequence = ++state.historySequence;
  const requestedRef = state.selectedRef;
  const requestedSearch = state.commitSearch;
  state.commits = [];
  state.commitTotal = 0;
  state.loadingMoreCommits = false;
  elements.commitCount.textContent = "";
  elements.commitList.replaceChildren(loadingMessage("Loading commits..."));
  state.loadSequence++;
  state.commit = null;
  closeDiffSearch();
  state.hasWorkingChanges = false;
  state.files = [];
  renderFiles();
  state.comments = [];
  state.orphans = [];
  renderCommitHeading();
  renderDiff();

  try {
    const page = await api(`/api/commits?ref=${encodeURIComponent(requestedRef)}&offset=0&search=${encodeURIComponent(requestedSearch)}`);
    if (sequence !== state.historySequence || requestedRef !== state.selectedRef || requestedSearch !== state.commitSearch) return true;
    state.commits = page.commits || [];
    state.hasWorkingChanges = Boolean(page.working);
    state.commitTotal = page.total || 0;
    state.commitTip = page.tip || "";
    state.loadedRef = requestedRef;
    renderCommitList();
    if (state.hasWorkingChanges || state.commits.length) await selectCommit(state.hasWorkingChanges ? workingID : state.commits[0].hash);
  } catch (error) {
    if (sequence !== state.historySequence || requestedRef !== state.selectedRef || requestedSearch !== state.commitSearch) return true;
    elements.commitList.replaceChildren(errorMessage(error));
    return false;
  }
  return true;
}

function renderCommitList() {
  elements.commitCount.textContent = state.commitTotal + Number(state.hasWorkingChanges);
  elements.commitList.replaceChildren();
  if (state.commitSearch && !state.commits.length) {
    elements.commitList.append(loadingMessage("No matching commits"));
    return;
  }
  if (state.hasWorkingChanges) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "commit-card working-card";
    button.dataset.hash = workingID;
    button.classList.toggle("selected", state.commit?.hash === workingID);
    button.textContent = "●  Uncommitted tracked changes";
    button.addEventListener("click", () => selectCommit(workingID));
    elements.commitList.append(button);
  }
  const graph = commitGraph(state.commits);
  for (const commit of state.commits) {
    const card = renderCommitCard(commit, graph.get(commit.hash));
    card.classList.toggle("selected", state.commit?.hash === commit.hash);
    elements.commitList.append(card);
  }
}

function commitGraph(commits) {
  const lanes = [];
  const graph = new Map();
  for (const commit of commits) {
    let column = lanes.indexOf(commit.hash);
    if (column < 0) {
      column = lanes.length;
      lanes.push(commit.hash);
    }
    const active = [...lanes];
    const parents = commit.parents || [];
    lanes.splice(column, 1, ...parents);
    graph.set(commit.hash, { active, column, parents: parents.length });
  }
  return graph;
}

function renderCommitCard(commit, graphState) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "commit-card";
  button.dataset.hash = commit.hash;
  button.title = commit.subject;

  const graph = renderGraph(graphState);
  const content = document.createElement("span");
  const title = document.createElement("span");
  title.className = "commit-title";
  for (const branch of branchesAt(commit.hash)) {
    const ref = document.createElement("span");
    ref.className = `commit-ref${branch.current ? " current" : ""}`;
    ref.textContent = branch.name;
    title.append(ref);
  }
  const subject = document.createElement("span");
  subject.className = "commit-subject";
  subject.textContent = commit.subject;
  title.append(subject);
  const meta = document.createElement("span");
  meta.className = "commit-meta";
  const hash = document.createElement("code");
  hash.textContent = commit.shortHash;
  const date = document.createElement("span");
  date.textContent = relativeDate(commit.date);
  meta.append(hash, date, changeStats(commit.filesChanged, commit.additions, commit.deletions));
  content.append(title, meta);
  button.append(graph, content);
  button.addEventListener("click", () => selectCommit(commit.hash));
  return button;
}

function branchesAt(hash) {
  return state.branches.filter((branch) => branch.hash === hash).sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
}

function renderGraph(graphState) {
  const graph = document.createElement("span");
  graph.className = "graph";
  const columns = Math.max(1, graphState.active.length, graphState.column + graphState.parents);
  graph.style.width = `${columns * 12}px`;
  for (let column = 0; column < graphState.active.length; column++) {
    const line = document.createElement("span");
    line.className = "graph-line";
    line.style.left = `${column * 12 + 5}px`;
    graph.append(line);
  }
  const node = document.createElement("span");
  node.className = "graph-node";
  node.style.left = `${graphState.column * 12 + 1}px`;
  graph.append(node);
  for (let parent = 1; parent < graphState.parents; parent++) {
    const merge = document.createElement("span");
    merge.className = "graph-merge";
    merge.style.left = `${(graphState.column + parent - 1) * 12 + 5}px`;
    graph.append(merge);
  }
  return graph;
}

async function loadMoreCommits() {
  if (state.loadingMoreCommits || state.commits.length >= state.commitTotal) return;
  state.loadingMoreCommits = true;
  const sequence = state.historySequence;
  const requestedRef = state.selectedRef;
  const requestedSearch = state.commitSearch;
  try {
    const page = await api(`/api/commits?tip=${encodeURIComponent(state.commitTip)}&offset=${state.commits.length}&search=${encodeURIComponent(requestedSearch)}`);
    if (sequence !== state.historySequence || requestedRef !== state.selectedRef || requestedSearch !== state.commitSearch) return;
    const known = new Set(state.commits.map((commit) => commit.hash));
    for (const commit of page.commits || []) {
      if (known.has(commit.hash)) continue;
      state.commits.push(commit);
    }
    state.commitTotal = page.total || state.commitTotal;
    renderCommitList();
  } catch (error) {
    if (sequence === state.historySequence && requestedRef === state.selectedRef && requestedSearch === state.commitSearch) {
      showToast(`Unable to load more commits: ${error.message}`);
    }
  } finally {
    if (sequence === state.historySequence) state.loadingMoreCommits = false;
  }
}

async function selectCommit(hash) {
  try {
    await flushPendingSave(false);
  } catch (_) {
    return;
  }
  const sequence = ++state.loadSequence;
  state.commit = null;
  closeDiffSearch();
  elements.openDiffSearch.disabled = true;
  state.files = [];
  renderFiles();
  state.contextLines = state.settings.contextLines;
  disposeVirtualDiff();
  state.virtualDiff = null;
  document.querySelectorAll(".commit-card").forEach((card) => {
    card.classList.toggle("selected", card.dataset.hash === hash);
  });
  elements.diffRoot.replaceChildren(loadingMessage("Loading diff..."));
  hideBanner();

  try {
    let [commit, review, viewedFiles] = await Promise.all([
      api(`/api/commits/${encodeURIComponent(hash)}?context=${state.contextLines}`),
      api(`/api/comments/${encodeURIComponent(hash)}`),
      api(`/api/viewed/${encodeURIComponent(hash)}`),
    ]);
    if (sequence !== state.loadSequence) return;
    if ((review.comments || []).some((comment) => !hasVisibleAnchor(comment, commit.files))) {
      commit = await api(`/api/commits/${encodeURIComponent(hash)}?context=100`);
      if (sequence !== state.loadSequence) return;
      state.contextLines = 100;
    }
    state.commit = commit;
    state.files = commit.files.map((file) => file.status === "deleted" ? file.oldPath : file.newPath);
    state.comments = review.comments || [];
    state.orphans = review.orphans || [];
    state.revisions.set(hash, review.revision);
    state.bases.set(hash, commentMap([...state.comments, ...state.orphans]));
    state.viewed = new Set(viewedFiles || []);
    if (review.recovered) {
      const suffix = state.orphans.length ? ` ${state.orphans.length} comment(s) could not be reattached automatically.` : "";
      showBanner(`Recovered comments from the same patch before a rebase.${suffix}`);
    }
    renderCommitHeading();
    renderFiles();
    renderDiff();
  } catch (error) {
    if (sequence === state.loadSequence) showFatal(error);
  }
}

function renderFiles() {
  elements.fileList.replaceChildren();
  const query = state.fileSearch.trim().toLowerCase();
  const files = state.files.filter((path) => path.toLowerCase().includes(query));
  elements.fileCount.textContent = state.files.length ? files.length : "";
  if (!state.commit) return;
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "file-tree-empty";
    empty.textContent = query ? "No matching files" : "No files";
    elements.fileList.append(empty);
    return;
  }
  const tree = new Map();
  for (const path of files) {
    let children = tree;
    for (const part of path.split("/")) {
      if (!children.has(part)) children.set(part, new Map());
      children = children.get(part);
    }
    children.set("", path);
  }
  appendFileTree(elements.fileList, tree, "");
}

function appendFileTree(parent, tree, prefix) {
  for (const [name, children] of [...tree.entries()].filter(([name]) => name).sort(([a], [b]) => a.localeCompare(b))) {
    const path = `${prefix}${name}`;
    const isFile = children.has("");
    const item = document.createElement(isFile ? "button" : "details");
    item.className = isFile ? "file-tree-file" : "file-tree-directory";
    if (isFile) {
      item.type = "button";
      item.textContent = name;
      item.title = children.get("");
      item.addEventListener("click", () => scrollToFile(children.get("")));
    } else {
      item.open = true;
      const summary = document.createElement("summary");
      summary.textContent = name;
      const nested = document.createElement("div");
      nested.className = "file-tree-children";
      appendFileTree(nested, children, `${path}/`);
      item.append(summary, nested);
    }
    parent.append(item);
  }
}

function scrollToFile(path) {
  const virtual = state.virtualDiff;
  if (!virtual) return;
  const index = virtual.blocks.findIndex((block) => (block.file.status === "deleted" ? block.file.oldPath : block.file.newPath) === path);
  if (index < 0) {
    showToast("This file has no textual diff in the selected commit.");
    return;
  }
  setSidebarOpen(false);
  const offset = virtual.heightIndex.sum(index) - elements.reviewToolbar.offsetHeight;
  const containerTop = virtual.container.getBoundingClientRect().top - elements.reviewPane.getBoundingClientRect().top + elements.reviewPane.scrollTop;
  elements.reviewPane.scrollTop = containerTop + offset;
  scheduleVirtualDiff();
}

function setSidebarOpen(open) {
  const toggle = elements.sidebarToggle;
  if ((toggle.getAttribute("aria-expanded") === "true") === open) return;
  toggle.setAttribute("aria-expanded", String(open));
  elements.sidebar.parentElement.classList.toggle("sidebar-open", open);
  if (open) elements.sidebar.focus({ preventScroll: true });
  else if (elements.sidebar.contains(document.activeElement)) toggle.focus({ preventScroll: true });
}

function arrangePhoneLayout(phone) {
  if (phone) {
    elements.sidebar.prepend(elements.projectControls);
    elements.reviewToolbar.before(elements.commitHeading);
  } else {
    elements.sidebarToggle.before(elements.projectControls);
    elements.reviewToolbar.prepend(elements.commitHeading);
  }
  scheduleVirtualDiff();
}

function renderCommitHeading() {
  elements.commitHeading.replaceChildren();
  const title = document.createElement("h1");
  const detail = document.createElement("p");
  if (!state.commit) {
    title.textContent = "Select a commit";
    detail.textContent = "Choose a branch and commit to start reviewing.";
  } else {
    title.textContent = state.commit.subject;
    detail.textContent = state.commit.hash === workingID ? "Tracked changes in the worktree and index • " : `${state.commit.shortHash} by ${state.commit.author} • ${formatDate(state.commit.date)} • `;
    detail.append(changeStats(state.commit.filesChanged, state.commit.additions, state.commit.deletions));
  }
  elements.commitHeading.append(title, detail);
  updateCopyButton();
}

function renderDiff(focusCommentID = "") {
  const viewport = captureDiffViewport();
  disposeVirtualDiff();
  elements.diffRoot.replaceChildren();
  elements.openDiffSearch.disabled = !state.commit?.files?.length;
  if (!state.commit) {
    elements.diffRoot.append(emptyState("No commit selected", "Select a commit to start reviewing."));
    return;
  }
  if (state.commit.body) elements.diffRoot.append(renderDescription(state.commit.body));
  if (!state.commit.files?.length) {
    if (state.orphans.length) elements.diffRoot.append(renderOrphans());
    elements.diffRoot.append(emptyState("No textual changes", "This commit has no diff to display."));
    return;
  }

  if (state.orphans.length) elements.diffRoot.append(renderOrphans());

  renderVirtualDiff(state.commit.files);
  restoreDiffViewport(viewport);
  renderDiffSearchStatus();
  updateCopyButton();
  if (focusCommentID) {
    requestAnimationFrame(() => document.querySelector(`[data-comment-id="${CSS.escape(focusCommentID)}"] textarea`)?.focus({ preventScroll: true }));
  }
}

function openDiffSearch() {
  elements.diffSearchForm.hidden = false;
  elements.openDiffSearch.setAttribute("aria-expanded", "true");
  elements.diffSearchInput.select();
  elements.diffSearchInput.focus();
}

function closeDiffSearch() {
  elements.diffSearchForm.hidden = true;
  elements.openDiffSearch.setAttribute("aria-expanded", "false");
  elements.diffSearchInput.value = "";
  const hadQuery = Boolean(state.diffSearch);
  state.diffSearch = "";
  state.diffMatchIndex = 0;
  if (hadQuery && state.commit) renderDiff();
}

function renderDiffSearchStatus() {
  const count = state.diffSearch ? state.virtualDiff.searchMatches.length : 0;
  elements.previousDiffMatch.disabled = elements.nextDiffMatch.disabled = count === 0;
  elements.diffSearchStatus.textContent = count
    ? `${state.diffMatchIndex + 1} of ${count} matching lines`
    : state.diffSearch ? "No matching lines" : "";
}

function activeDiffMatchRow() {
  const virtual = state.virtualDiff;
  const match = virtual?.searchMatches[state.diffMatchIndex];
  if (!match) return null;
  return virtual.mounted.get(match.blockIndex)?.querySelectorAll(".line-row")[match.lineIndex];
}

function revealDiffMatch() {
  const virtual = state.virtualDiff;
  const match = virtual?.searchMatches[state.diffMatchIndex];
  if (!match) return;
  virtual.container.querySelector(".diff-search-match")?.classList.remove("diff-search-match");
  const pane = elements.reviewPane;
  if (!virtual.mounted.has(match.blockIndex)) {
    const containerTop = virtual.container.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    pane.scrollTop = containerTop + virtual.heightIndex.sum(match.blockIndex);
    updateVirtualDiff();
  }
  const row = activeDiffMatchRow();
  if (!row) return;
  row.classList.add("diff-search-match");
  const toolbarBottom = elements.reviewToolbar.getBoundingClientRect().bottom;
  const viewportBottom = pane.getBoundingClientRect().bottom;
  pane.scrollTop += row.getBoundingClientRect().top - (toolbarBottom + (viewportBottom - toolbarBottom) / 2);
  renderDiffSearchStatus();
}

function moveDiffMatch(direction) {
  const count = state.virtualDiff?.searchMatches.length || 0;
  if (!count) return;
  state.diffMatchIndex = (state.diffMatchIndex + direction + count) % count;
  revealDiffMatch();
}

function renderDescription(body) {
  const description = document.createElement("details");
  description.className = "commit-description";
  const summary = document.createElement("summary");
  summary.textContent = "Commit description";
  const content = document.createElement("div");
  content.className = "commit-description-content";
  content.textContent = body;
  description.append(summary, content);
  return description;
}

function renderVirtualDiff(files) {
  const zoom = state.diffZoom;
  const lineHeight = diffLineHeight();
  const previous = state.virtualDiff?.files === files && state.virtualDiff.zoom === zoom ? state.virtualDiff : null;
  const priorHeights = new Map(previous?.blocks.map((block, index) => [block.key, previous.heights[index]]) || []);
  const blocks = [];
  const searchMatches = [];
  const matchesSearch = (line) => line.content.toLowerCase().includes(state.diffSearch);
  for (const [fileIndex, file] of files.entries()) {
    const first = blocks.length;
    if (state.settings.collapseViewed && state.viewed.has(fileViewKey(file)) &&
        !(state.diffSearch && file.hunks.some((hunk) => hunk.lines.some(matchesSearch)))) {
      blocks.push({ file, collapsed: true, showHeader: true, key: `${fileIndex}:collapsed` });
      blocks[first].last = true;
      continue;
    }
    if (file.binary || !file.hunks.length) {
      blocks.push({ file, binary: true, showHeader: true, last: true, key: `${fileIndex}:binary` });
      continue;
    }
    let showHeader = true;
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const expandable = hasOmittedContextBefore(file.hunks, hunkIndex);
      for (let start = 0; start < hunk.lines.length; start += virtualBlockLines) {
        const lines = hunk.lines.slice(start, start + virtualBlockLines);
        if (state.diffSearch) {
          lines.forEach((line, lineIndex) => {
            if (matchesSearch(line)) searchMatches.push({ blockIndex: blocks.length, lineIndex });
          });
        }
        blocks.push({ file, hunk, lines, showHeader, showHunk: start === 0, expandable, key: `${fileIndex}:${hunkIndex}:${start}` });
        showHeader = false;
      }
    }
    if (blocks.length > first) blocks[blocks.length - 1].last = true;
  }
  const heights = blocks.map((block) => priorHeights.get(block.key) ?? (block.collapsed || block.binary ? 70 : block.lines.length * lineHeight + (block.showHeader ? 48 : 0) + (block.showHunk ? 30 : 0) + (block.last ? 19 : 0)));
  state.diffMatchIndex = Math.min(state.diffMatchIndex, Math.max(0, searchMatches.length - 1));
  state.virtualDiff = { files, zoom, blocks, searchMatches, heights, heightIndex: createHeightIndex(heights), start: 0, end: 0, container: null, scheduled: false, mounted: new Map(), observer: null };
  const container = document.createElement("div");
  container.className = "virtual-diff";
  state.virtualDiff.container = container;
  const virtual = state.virtualDiff;
  virtual.observer = new ResizeObserver((entries) => {
    if (state.virtualDiff !== virtual) return;
    for (const { target: section } of entries) {
      if (!section.isConnected) continue;
      const index = Number(section.dataset.virtualIndex);
      const nextHeight = section.getBoundingClientRect().height + parseFloat(getComputedStyle(section).marginBottom);
      const difference = nextHeight - virtual.heights[index];
      if (!difference) continue;
      virtual.heights[index] = nextHeight;
      virtual.heightIndex.add(index, difference);
    }
    scheduleVirtualDiff();
  });
  elements.diffRoot.append(container);
  updateVirtualDiff();
}

function hasOmittedContextBefore(hunks, index) {
  const current = /^@@ -(\d+)(?:,(\d+))? \+/.exec(hunks[index].header);
  if (!current) return false;
  const start = Number(current[1]);
  if (index === 0) return start > 1;
  const previous = /^@@ -(\d+)(?:,(\d+))? \+/.exec(hunks[index - 1].header);
  return Boolean(previous) && start > Number(previous[1]) + Number(previous[2] ?? 1);
}

function updateVirtualDiff() {
  const virtual = state.virtualDiff;
  if (!virtual?.container || !state.commit) return;
  virtual.scheduled = false;
  const containerTop = virtual.container.getBoundingClientRect().top - elements.reviewPane.getBoundingClientRect().top + elements.reviewPane.scrollTop;
  const viewportStart = Math.max(0, elements.reviewPane.scrollTop - containerTop - virtualOverscan);
  const viewportEnd = elements.reviewPane.scrollTop - containerTop + elements.reviewPane.clientHeight + virtualOverscan;
  const start = virtual.heightIndex.find(viewportStart);
  const end = Math.min(virtual.blocks.length, virtual.heightIndex.find(viewportEnd) + 1);
  const offset = virtual.heightIndex.sum(start);
  const viewport = captureDiffViewport();
  virtual.start = start;
  virtual.end = end;
  const top = document.createElement("div");
  top.className = "virtual-spacer";
  top.style.height = `${offset}px`;
  const bottom = document.createElement("div");
  bottom.className = "virtual-spacer";
  bottom.style.height = `${virtual.heightIndex.total() - virtual.heightIndex.sum(end)}px`;
  // Reuse overlapping blocks: replacing them destroys editor focus and selection.
  for (const [index, section] of virtual.mounted) {
    if (index >= start && index < end) continue;
    virtual.observer.unobserve(section);
    section.remove();
    virtual.mounted.delete(index);
  }
  virtual.container.querySelectorAll(":scope > .virtual-spacer").forEach((node) => node.remove());
  virtual.container.prepend(top);
  for (let index = start; index < end; index++) {
    if (!virtual.mounted.has(index)) {
      const section = renderVirtualBlock(virtual.blocks[index], index);
      virtual.mounted.set(index, section);
      const next = [...virtual.container.children].find(node => Number(node.dataset.virtualIndex) > index);
      virtual.container.insertBefore(section, next || null);
    }
  }
  virtual.container.append(bottom);
  activeDiffMatchRow()?.classList.add("diff-search-match");
  restoreDiffViewport(viewport, false);
}

function renderVirtualBlock(block, index) {
  const section = document.createElement("section");
  section.className = "file-diff virtual-block";
  section.classList.toggle("virtual-first", block.showHeader);
  section.classList.toggle("virtual-last", Boolean(block.last));
  section.dataset.virtualIndex = index;
  section.classList.toggle("viewed", state.viewed.has(fileViewKey(block.file)));
  if (block.showHeader) {
    const header = document.createElement("header");
    header.className = "file-header";
    const status = document.createElement("span");
    status.className = "file-status";
    status.textContent = block.file.status;
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = block.file.status === "deleted" ? block.file.oldPath : block.file.newPath;
    header.append(status, name, changeStats(null, block.file.additions, block.file.deletions), renderViewedControl(block.file, section));
    section.append(header);
  }
  if (block.collapsed) {
    // The header represents the entire viewed file in the virtual list.
  } else if (block.binary) {
    const note = document.createElement("div");
    note.className = "binary-note";
    note.textContent = block.file.binary ? "Binary file changed" : "File metadata changed";
    section.append(note);
  } else {
    const table = document.createElement("table");
    table.className = "diff-table";
    const body = document.createElement("tbody");
    if (block.showHunk) {
      const hunkRow = document.createElement("tr");
      hunkRow.className = "hunk-row";
      const hunkCell = document.createElement("td");
      hunkCell.colSpan = 3;
      const hunkHeader = document.createElement("div");
      hunkHeader.className = "hunk-header";
      const hunkLabel = document.createElement("span");
      hunkLabel.textContent = block.hunk.header;
      hunkLabel.title = block.hunk.header;
      hunkHeader.append(hunkLabel);
      if (state.contextLines < 100 && block.expandable) {
        const expand = document.createElement("button");
        expand.type = "button";
        expand.className = "expand-context";
        expand.textContent = "Expand context";
        expand.addEventListener("click", (event) => expandContext(event.currentTarget));
        hunkHeader.prepend(expand);
      }
      hunkCell.append(hunkHeader);
      hunkRow.append(hunkCell);
      body.append(hunkRow);
    }
    for (const line of block.lines) appendDiffLine(body, block.file, line);
    table.append(body);
    section.append(table);
  }
  state.virtualDiff.observer.observe(section);
  return section;
}

function renderViewedControl(file, section) {
  const viewedKey = fileViewKey(file);
  const commitHash = state.commit.hash;
  const projectID = state.projectID;
  const control = document.createElement("label");
  control.className = "viewed-control";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.viewed.has(viewedKey);
  control.append(checkbox, document.createTextNode("Viewed"));
  checkbox.addEventListener("change", () => {
    const viewed = checkbox.checked;
    if (viewed) state.viewed.add(viewedKey);
    else state.viewed.delete(viewedKey);
    if (state.settings.collapseViewed) refreshViewedFile(file, section.getBoundingClientRect().top);
    else section.classList.toggle("viewed", viewed);
    const chainKey = `${commitHash}\u0000${viewedKey}`;
    const previous = state.viewedSaveChains.get(chainKey) || Promise.resolve();
    const save = previous.catch(() => {}).then(() => api(`/api/viewed/${encodeURIComponent(commitHash)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-DiffNote-Project": projectID },
      body: JSON.stringify({ fileKey: viewedKey, viewed }),
    }));
    state.viewedSaveChains.set(chainKey, save);
    void save.catch((error) => {
      if (state.commit?.hash === commitHash && state.viewed.has(viewedKey) === viewed) {
        if (viewed) state.viewed.delete(viewedKey);
        else state.viewed.add(viewedKey);
        if (state.settings.collapseViewed) refreshViewedFile(file);
        else section.classList.toggle("viewed", !viewed);
      }
      showToast(`Unable to update viewed file: ${error.message}`);
    });
  });
  return control;
}

function refreshViewedFile(file, viewportTop) {
  renderDiff();
  const virtual = state.virtualDiff;
  const index = virtual?.blocks.findIndex((block) => block.file === file);
  if (index == null || index < 0 || viewportTop == null) return;
  const containerTop = virtual.container.getBoundingClientRect().top - elements.reviewPane.getBoundingClientRect().top + elements.reviewPane.scrollTop;
  elements.reviewPane.scrollTop = containerTop + virtual.heightIndex.sum(index) - (viewportTop - elements.reviewPane.getBoundingClientRect().top);
  scheduleVirtualDiff();
}

function appendDiffLine(body, file, line) {
  const anchor = lineAnchor(file, line);
  const lineComments = anchor ? state.comments.filter((comment) => sameAnchor(comment, anchor)) : [];
  const row = document.createElement("tr");
  row.className = `line-row ${line.kind}${lineComments.length ? " has-comment" : ""}`;
  if (anchor) row.dataset.anchor = anchorKey(anchor);
  row.append(lineNumberCell(line.oldLine), lineNumberCell(line.newLine));
  const codeCell = document.createElement("td");
  codeCell.className = "line-code";
  const code = document.createElement("code");
  appendHighlightedCode(code, line.content || " ", file.status === "deleted" ? file.oldPath : file.newPath);
  codeCell.append(code);
  if (anchor) {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "add-comment";
    add.textContent = "+";
    add.title = `Comment on ${anchor.side} line ${anchor.line}`;
    add.setAttribute("aria-label", add.title);
    add.addEventListener("click", () => addComment(anchor));
    codeCell.append(add);
  }
  row.append(codeCell);
  body.append(row);
  for (const comment of lineComments) body.append(renderComment(comment));
}

function disposeVirtualDiff() {
  state.virtualDiff?.observer?.disconnect();
}

function captureDiffViewport() {
  if (!state.virtualDiff?.container?.isConnected) return null;
  const top = elements.reviewPane.getBoundingClientRect().top + elements.reviewToolbar.getBoundingClientRect().height;
  const rows = [...elements.diffRoot.querySelectorAll(".line-row[data-anchor]")];
  const row = rows.find(row => row.getBoundingClientRect().top >= top);
  return row ? { key: row.dataset.anchor, top: row.getBoundingClientRect().top } : null;
}

function restoreDiffViewport(viewport, render = true) {
  const virtual = state.virtualDiff;
  if (!viewport || !virtual) return;
  let row = [...elements.diffRoot.querySelectorAll(".line-row[data-anchor]")].find(row => row.dataset.anchor === viewport.key);
  if (!row && render) {
    const anchor = JSON.parse(viewport.key);
    const index = virtual.blocks.findIndex(block => block.lines?.some(line => {
      const candidate = lineAnchor(block.file, line);
      return candidate && candidate.filePath === anchor[0] && candidate.side === anchor[1] && candidate.line === anchor[2] && candidate.context === anchor[3];
    }));
    if (index < 0) return;
    const containerTop = virtual.container.getBoundingClientRect().top - elements.reviewPane.getBoundingClientRect().top + elements.reviewPane.scrollTop;
    elements.reviewPane.scrollTop = containerTop + virtual.heightIndex.sum(index);
    updateVirtualDiff();
    row = [...elements.diffRoot.querySelectorAll(".line-row[data-anchor]")].find(row => row.dataset.anchor === viewport.key);
  }
  if (row) elements.reviewPane.scrollTop += row.getBoundingClientRect().top - viewport.top;
  if (render) scheduleVirtualDiff();
}

function createHeightIndex(heights) {
  const tree = Array(heights.length + 1).fill(0);
  const index = {
    add(position, difference) {
      for (let current = position + 1; current < tree.length; current += current & -current) tree[current] += difference;
    },
    sum(end) {
      let total = 0;
      for (let current = end; current > 0; current -= current & -current) total += tree[current];
      return total;
    },
    total() {
      return this.sum(heights.length);
    },
    find(offset) {
      let position = 0;
      let bit = 1;
      while (bit < tree.length) bit <<= 1;
      for (bit >>= 1; bit; bit >>= 1) {
        const next = position + bit;
        if (next < tree.length && tree[next] <= offset) {
          position = next;
          offset -= tree[next];
        }
      }
      return position;
    },
  };
  for (let position = 0; position < heights.length; position++) index.add(position, heights[position]);
  return index;
}

function scheduleVirtualDiff() {
  const virtual = state.virtualDiff;
  if (!virtual || virtual.scheduled) return;
  virtual.scheduled = true;
  requestAnimationFrame(updateVirtualDiff);
}

function changeStats(files, additions, deletions) {
  const stats = document.createElement("span");
  stats.className = "change-stats";
  if (files != null) {
    const fileCount = document.createElement("span");
    fileCount.textContent = `${files} file${files === 1 ? "" : "s"}`;
    stats.append(fileCount);
  }
  const added = document.createElement("span");
  added.className = "stat-additions";
  added.textContent = `+${additions || 0}`;
  const deleted = document.createElement("span");
  deleted.className = "stat-deletions";
  deleted.textContent = `-${deletions || 0}`;
  stats.append(added, deleted);
  return stats;
}

function lineNumberCell(value) {
  const cell = document.createElement("td");
  cell.className = "line-number";
  cell.textContent = value ?? "";
  return cell;
}

function fileViewKey(file) {
  return `${state.commit?.hash || ""}\u0000${file.oldPath}\u0000${file.newPath}`;
}

function anchorKey(anchor) {
  return JSON.stringify([anchor.filePath, anchor.side, anchor.line, anchor.context]);
}

async function expandContext(button) {
  if (!state.commit || state.contextLines >= 100) return;
  const anchorRow = nextAnchorRow(button.closest("tr"));
  const viewportTop = anchorRow?.getBoundingClientRect().top;
  const viewportAnchor = anchorRow?.dataset.anchor;
  const hash = state.commit.hash;
  const contextLines = Math.min(100, state.contextLines + 10);
  const sequence = ++state.loadSequence;
  showToast("Loading more context...");
  try {
    const commit = await api(`/api/commits/${encodeURIComponent(hash)}?context=${contextLines}`);
    if (sequence !== state.loadSequence || state.commit?.hash !== hash) return;
    state.commit = commit;
    state.contextLines = contextLines;
    renderDiff();
    if (viewportAnchor && viewportTop != null) restoreDiffViewport({ key: viewportAnchor, top: viewportTop });
  } catch (error) {
    if (sequence === state.loadSequence) showToast(`Unable to expand: ${error.message}`);
  }
}

function nextAnchorRow(row) {
  for (let current = row?.nextElementSibling; current; current = current.nextElementSibling) {
    if (current.dataset.anchor) return current;
  }
  return null;
}

function appendHighlightedCode(element, source, path) {
  if (source.length > maxHighlightedLineLength) {
    element.textContent = source;
    return;
  }
  const hashComments = /\.(py|rb|sh|ya?ml|toml)$/i.test(path);
  const pattern = hashComments
    ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:async|await|break|case|catch|class|const|continue|def|default|defer|do|else|enum|export|false|finally|for|from|func|function|go|if|import|in|interface|let|map|match|new|nil|null|package|pass|private|public|range|return|select|struct|switch|throw|true|try|type|var|while|yield)\b|\b\d+(?:\.\d+)?\b)/g
    : /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:async|await|break|case|catch|class|const|continue|def|default|defer|do|else|enum|export|false|finally|for|from|func|function|go|if|import|in|interface|let|map|match|new|nil|null|package|pass|private|public|range|return|select|struct|switch|throw|true|try|type|var|while|yield)\b|\b\d+(?:\.\d+)?\b)/g;
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    element.append(document.createTextNode(source.slice(cursor, match.index)));
    const token = document.createElement("span");
    token.className = syntaxClass(match[0]);
    token.textContent = match[0];
    element.append(token);
    cursor = match.index + match[0].length;
  }
  element.append(document.createTextNode(source.slice(cursor)));
}

function syntaxClass(token) {
  if (token.startsWith("//") || token.startsWith("/*") || token.startsWith("#")) return "syntax-comment";
  if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) return "syntax-string";
  if (/^\d/.test(token)) return "syntax-number";
  return "syntax-keyword";
}

function lineAnchor(file, line) {
  if (line.kind === "meta") return null;
  if (line.kind === "delete") {
    return { filePath: file.oldPath, side: "old", line: line.oldLine, context: line.content };
  }
  return { filePath: file.newPath, side: "new", line: line.newLine, context: line.content };
}

function sameAnchor(comment, anchor) {
  return comment.filePath === anchor.filePath && comment.side === anchor.side && comment.line === anchor.line && comment.context === anchor.context;
}

function hasVisibleAnchor(comment, files) {
  for (const file of files || []) {
    for (const hunk of file.hunks || []) {
      for (const line of hunk.lines || []) {
        const anchor = lineAnchor(file, line);
        if (anchor && sameAnchor(comment, anchor)) return true;
      }
    }
  }
  return false;
}

function addComment(anchor) {
  const key = anchorKey(anchor);
  const row = elements.diffRoot.querySelector(`[data-anchor="${CSS.escape(key)}"]`);
  const comment = {
    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    commitHash: state.commit.hash,
    patchId: state.commit.patchId,
    ...anchor,
    body: "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.comments.push(comment);
  if (!row) {
    renderDiff(comment.id);
    return;
  }
  row.classList.add("has-comment");
  const commentRow = renderComment(comment);
  row.after(commentRow);
  commentRow.querySelector("textarea").focus({ preventScroll: true });
}

function renderComment(comment) {
  const row = document.createElement("tr");
  row.className = "comment-row";
  row.dataset.commentId = comment.id;
  const cell = document.createElement("td");
  cell.colSpan = 3;
  cell.className = "comment-cell";
  const box = document.createElement("div");
  box.className = "comment-box";
  const textarea = document.createElement("textarea");
  textarea.value = comment.body;
  textarea.placeholder = "Leave review feedback for the coding agent...";
  textarea.setAttribute("aria-label", `Comment for ${comment.filePath} line ${comment.line}`);
  textarea.addEventListener("input", () => {
    comment.body = textarea.value;
    comment.updatedAt = new Date().toISOString();
    scheduleSave();
    updateCopyButton();
  });
  textarea.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      saveComments(true);
    }
  });
  const actions = document.createElement("div");
  actions.className = "comment-actions";
  const hint = document.createElement("span");
  hint.textContent = `${comment.side} line ${comment.line} • Ctrl+Enter to save`;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "delete-comment";
  remove.textContent = "Delete";
  remove.addEventListener("click", () => {
    state.comments = state.comments.filter((item) => item.id !== comment.id);
    state.orphans = state.orphans.filter((item) => item.id !== comment.id);
    renderDiff();
    scheduleSave();
  });
  actions.append(hint, remove);
  box.append(textarea, actions);
  cell.append(box);
  row.append(cell);
  return row;
}

function renderOrphans() {
  const section = document.createElement("section");
  section.className = "orphaned-comments";
  const heading = document.createElement("h2");
  heading.textContent = "Unattached comments";
  const explanation = document.createElement("p");
  explanation.textContent = "These comments were preserved, but their original line context is missing or ambiguous.";
  section.append(heading, explanation);
  for (const comment of state.orphans) {
    const card = document.createElement("div");
    card.className = "orphan-card";
    const location = document.createElement("code");
    location.textContent = `${comment.filePath}:${comment.line} (${comment.side})`;
    const context = document.createElement("pre");
    context.textContent = comment.context;
    const body = document.createElement("textarea");
    body.value = comment.body;
    body.setAttribute("aria-label", `Unattached comment for ${comment.filePath} line ${comment.line}`);
    body.addEventListener("input", () => {
      comment.body = body.value;
      scheduleSave();
      updateCopyButton();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "delete-comment";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => {
      state.orphans = state.orphans.filter((item) => item.id !== comment.id);
      renderDiff();
      scheduleSave();
    });
    card.append(location, context, body, remove);
    section.append(card);
  }
  return section;
}

function scheduleSave() {
  if (!state.commit) return;
  if (state.pendingSave?.timer) clearTimeout(state.pendingSave.timer);
  state.pendingSave = {
    hash: state.commit.hash,
    comments: reviewPayload(),
    generation: ++state.saveGeneration,
    timer: setTimeout(() => void flushPendingSave(false).catch(() => {}), 350),
  };
  state.dirty = true;
  updateSaveControls();
}

async function saveComments(showConfirmation) {
  if (!state.commit) return;
  if (state.pendingSave?.timer) clearTimeout(state.pendingSave.timer);
  state.pendingSave = { hash: state.commit.hash, comments: reviewPayload(), generation: ++state.saveGeneration, timer: null };
  await flushPendingSave(showConfirmation);
}

function reviewPayload() {
  return [...state.comments, ...state.orphans]
    .filter((comment) => comment.body.trim())
    .map((comment) => ({ ...comment, body: comment.body.trim() }));
}

async function flushPendingSave(showConfirmation) {
  if (state.pendingSave?.timer) clearTimeout(state.pendingSave.timer);
  if (!state.saveLoop) {
    state.saveLoop = drainPendingSaves().finally(() => {
      state.saveLoop = null;
    });
  }
  try {
    await state.saveLoop;
    state.dirty = Boolean(state.pendingSave);
    updateSaveControls();
    if (showConfirmation) showToast("Review saved");
  } catch (error) {
    showToast(`Save failed: ${error.message}`);
    throw error;
  }
}

async function drainPendingSaves() {
  while (state.pendingSave) {
    const pending = state.pendingSave;
    state.pendingSave = null;
    state.activeSave = pending;
    try {
      await persistReview(pending);
    } catch (error) {
      if (!state.pendingSave && pending.generation === state.saveGeneration) {
        state.pendingSave = { ...pending, timer: null };
      }
      throw error;
    } finally {
      state.activeSave = null;
    }
  }
}

async function persistReview(review) {
  let comments = review.comments;
  let revision = state.revisions.get(review.hash);
  let result;
  try {
    result = await putReview(review.hash, comments, revision);
  } catch (error) {
    if (error.status !== 409) throw error;
    const latest = await api(`/api/comments/${encodeURIComponent(review.hash)}`);
    const remoteComments = [...(latest.comments || []), ...(latest.orphans || [])];
    const base = state.bases.get(review.hash);
    comments = mergeConcurrentComments(comments, remoteComments, base);
    if (state.commit?.hash === review.hash && review.generation === state.saveGeneration) {
      applyCommentSnapshot(comments);
    }
    if (state.pendingSave?.hash === review.hash && state.pendingSave.generation > review.generation) {
      state.pendingSave.comments = mergeConcurrentComments(state.pendingSave.comments, remoteComments, base);
      if (state.commit?.hash === review.hash) applyCommentSnapshot(state.pendingSave.comments);
    }
    revision = latest.revision;
    result = await putReview(review.hash, comments, revision);
    if (state.commit?.hash === review.hash && review.generation === state.saveGeneration) {
      const refreshed = await api(`/api/comments/${encodeURIComponent(review.hash)}`);
      state.comments = refreshed.comments || [];
      state.orphans = refreshed.orphans || [];
      renderDiff();
      showBanner("Concurrent review changes were merged without discarding either version.");
    }
  }
  state.revisions.set(review.hash, result.revision);
  state.bases.set(review.hash, commentMap(comments));
}

function putReview(hash, comments, revision) {
  return api(`/api/comments/${encodeURIComponent(hash)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ comments, revision }),
  });
}

function mergeConcurrentComments(local, remote, base = new Map()) {
  const localByID = commentMap(local);
  const remoteByID = commentMap(remote);
  const ids = new Set([...base.keys(), ...localByID.keys(), ...remoteByID.keys()]);
  const merged = [];
  for (const id of ids) {
    const baseComment = base.get(id);
    const localComment = localByID.get(id);
    const remoteComment = remoteByID.get(id);
    if (!baseComment) {
      if (localComment) merged.push(localComment);
      if (remoteComment && (!localComment || commentSignature(remoteComment) !== commentSignature(localComment))) {
        merged.push(localComment ? concurrentCopy(remoteComment) : remoteComment);
      }
      continue;
    }
    if (!localComment && !remoteComment) continue;
    if (!localComment) {
      if (commentSignature(remoteComment) !== commentSignature(baseComment)) merged.push(remoteComment);
      continue;
    }
    if (!remoteComment) {
      if (commentSignature(localComment) !== commentSignature(baseComment)) merged.push(localComment);
      continue;
    }
    const localChanged = commentSignature(localComment) !== commentSignature(baseComment);
    const remoteChanged = commentSignature(remoteComment) !== commentSignature(baseComment);
    if (!localChanged && remoteChanged) merged.push(remoteComment);
    else {
      merged.push(localComment);
      if (localChanged && remoteChanged && commentSignature(localComment) !== commentSignature(remoteComment)) {
        merged.push(concurrentCopy(remoteComment));
      }
    }
  }
  return merged;
}

function concurrentCopy(comment) {
  return {
    ...comment,
    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    body: `Concurrent version:\n${comment.body}`,
  };
}

function applyCommentSnapshot(comments) {
  state.comments = comments.filter((comment) => hasVisibleAnchor(comment, state.commit?.files));
  state.orphans = comments.filter((comment) => !hasVisibleAnchor(comment, state.commit?.files));
  renderDiff();
}

function commentMap(comments) {
  return new Map(comments.map((comment) => [comment.id, { ...comment }]));
}

function commentSignature(comment) {
  return JSON.stringify([comment.filePath, comment.side, comment.line, comment.context, comment.body]);
}

function updateCopyButton() {
  elements.copyReview.disabled = !state.commit || ![...state.comments, ...state.orphans].some((comment) => comment.body.trim());
  updateSaveControls();
}

function updateSaveControls() {
  elements.saveStatus.textContent = state.dirty ? "Unsaved" : "Saved";
  elements.saveStatus.classList.toggle("unsaved", state.dirty);
}

async function copyReview() {
  if (!state.commit) return;
  if (![...state.comments, ...state.orphans].some((comment) => comment.body.trim())) return;
  try {
    await saveComments(false);
  } catch (_) {
    return;
  }
  const comments = state.comments.filter((comment) => comment.body.trim());
  const orphans = state.orphans.filter((comment) => comment.body.trim());

  const lines = [
    `## Review of ${state.commit.shortHash}: ${state.commit.subject}`,
    "",
  ];
  for (const comment of comments) {
    const path = comment.filePath.replaceAll("`", "\\`");
    lines.push(`- \`${path}:${comment.line}\` (${comment.side} line)`);
    if (comment.context) lines.push(`  > ${comment.context.slice(0, 240)}`);
    for (const bodyLine of comment.body.trim().split("\n")) lines.push(`  ${bodyLine}`);
    lines.push("");
  }
  if (orphans.length) {
    lines.push("### Unattached comments", "");
    for (const comment of orphans) {
      const path = comment.filePath.replaceAll("`", "\\`");
      lines.push(`- \`${path}:${comment.line}\` (${comment.side} line, outdated anchor)`);
      if (comment.context) lines.push(`  > ${comment.context.slice(0, 240)}`);
      for (const bodyLine of comment.body.trim().split("\n")) lines.push(`  ${bodyLine}`);
      lines.push("");
    }
  }
  const text = lines.join("\n").trimEnd() + "\n";
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
  const count = comments.length + orphans.length;
  showToast(`Copied ${count} comment${count === 1 ? "" : "s"}`);
}

function relativeDate(value) {
  const date = new Date(value);
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const units = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function diffLineHeight() {
  // Keep the viewport from mounting thousands of rows at the lowest zoom levels.
  return Math.max(4, Math.round(state.settings.lineHeight * state.diffZoom / 100));
}

function updateDiffZoomValue() {
  const value = `${elements.diffZoom.value}%`;
  elements.diffZoomValue.value = value;
  elements.diffZoom.setAttribute("aria-valuetext", value);
}

function applyDiffZoom() {
  const root = document.documentElement;
  root.style.setProperty("--code-size", `${state.settings.fontSize * state.diffZoom / 100}px`);
  root.style.setProperty("--code-line-height", `${diffLineHeight()}px`);
}

function applySettings() {
  const fonts = {
    github: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    system: "monospace",
    jetbrains: '"JetBrains Mono", "DejaVu Sans Mono", monospace',
    fira: '"Fira Code", "DejaVu Sans Mono", monospace',
  };
  const root = document.documentElement;
  if (state.settings.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = state.settings.theme;
  root.style.setProperty("--code-font", fonts[state.settings.font] || fonts.github);
  applyDiffZoom();
  root.style.setProperty("--sidebar-width", `${state.settings.sidebarWidth}px`);
  root.style.setProperty("--commit-list-height", `${state.settings.commitListHeight}px`);
  root.classList.toggle("no-wrap", !state.settings.wrapLines);
}

function enableSplitResize(resizer, setting, minimum, maximum) {
  resizer.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = state.settings[setting];
    document.body.classList.add("resizing-split");
    const move = (moveEvent) => {
      const height = Math.max(minimum, Math.min(maximum, startHeight + moveEvent.clientY - startY));
      state.settings = { ...state.settings, [setting]: height };
      applySettings();
    };
    const finish = () => {
      document.body.classList.remove("resizing-split");
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
      void api("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.settings),
      }).catch((error) => showToast(`Unable to save layout: ${error.message}`));
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", finish, { once: true });
  });
}

function fillSettingsForm(settings) {
  for (const [name, value] of Object.entries(settings)) {
    const input = elements.settingsForm.elements.namedItem(name);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = value;
    else input.value = value;
  }
  updateSettingOutputs();
}

function readSettingsForm() {
  const form = new FormData(elements.settingsForm);
  return {
    font: form.get("font"),
    fontSize: Number(form.get("fontSize")),
    lineHeight: Number(form.get("lineHeight")),
    theme: form.get("theme"),
    wrapLines: form.get("wrapLines") === "on",
    sidebarWidth: Number(form.get("sidebarWidth")),
    commitListHeight: state.settings.commitListHeight,
    contextLines: Number(form.get("contextLines")),
    collapseViewed: form.get("collapseViewed") === "on",
  };
}

function updateSettingOutputs() {
  for (const output of elements.settingsForm.querySelectorAll("output[data-for]")) {
    const input = elements.settingsForm.elements.namedItem(output.dataset.for);
    output.value = `${input.value}px`;
  }
}

function loadingMessage(text) {
  const element = document.createElement("div");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function errorMessage(error) {
  return emptyState("Unable to load", error.message);
}

function emptyState(title, detail) {
  const element = document.createElement("div");
  element.className = "empty-state";
  const content = document.createElement("div");
  const heading = document.createElement("strong");
  heading.textContent = title;
  const description = document.createElement("span");
  description.textContent = detail;
  content.append(heading, description);
  element.append(content);
  return element;
}

function showBanner(message) {
  elements.statusBanner.textContent = message;
  elements.statusBanner.hidden = false;
}

function hideBanner() {
  elements.statusBanner.hidden = true;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => elements.toast.classList.remove("visible"), 2200);
}

function showFatal(error) {
  elements.diffRoot.replaceChildren(errorMessage(error));
  showToast(error.message);
}

elements.branchSource.addEventListener("change", async () => {
  const previousSource = state.branchSource;
  const previousRef = state.selectedRef;
  state.branchSource = elements.branchSource.value;
  const first = branchesForSource(state.branchSource)[0];
  if (!first) return;
  state.selectedRef = first.name;
  elements.branchSearch.value = "";
  renderBranchOptions();
  if (!await loadCommits()) {
    state.branchSource = previousSource;
    state.selectedRef = previousRef;
    renderBranches();
  }
});
elements.branchSearch.addEventListener("input", renderBranchOptions);
elements.branchSelect.addEventListener("change", async () => {
  if (!elements.branchSelect.value) return;
  const previousRef = state.loadedRef;
  state.selectedRef = elements.branchSelect.value;
  if (!await loadCommits()) {
    state.selectedRef = previousRef;
    state.branchSource = branchSourceFor(previousRef);
    renderBranches();
  }
});
function filterCommits() {
  const query = elements.commitSearch.value.trim();
  if (query === state.commitSearch) return;
  state.commitSearch = query;
  void loadCommits();
}

elements.commitSearch.addEventListener("input", () => {
  clearTimeout(elements.commitSearch.timer);
  elements.commitSearch.timer = setTimeout(filterCommits, 300);
});
elements.commitSearch.addEventListener("keydown", (event) => {
  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  event.preventDefault();
  if (event.key === "Escape") elements.commitSearch.value = "";
  clearTimeout(elements.commitSearch.timer);
  filterCommits();
});
elements.projectSelect.addEventListener("change", async () => {
  try {
    await flushPendingSave(false);
    await api("/api/projects/select", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: elements.projectSelect.value }),
    });
    location.reload();
  } catch (error) {
    showToast(`Unable to select project: ${error.message}`);
    renderProjects();
  }
});
elements.addProject.addEventListener("click", () => {
  elements.projectForm.reset();
  elements.projectDialog.showModal();
  const input = elements.projectForm.elements.namedItem("path");
  void loadProjectPaths("").then((result) => {
    if (!elements.projectDialog.open) return;
    if (!input.value) input.value = result.home;
    input.focus();
  });
});
elements.projectDialog.addEventListener("close", () => {
  state.pathRequestGeneration++;
  clearTimeout(loadProjectPaths.timer);
});
elements.projectForm.elements.namedItem("path").addEventListener("input", (event) => {
  clearTimeout(loadProjectPaths.timer);
  loadProjectPaths.timer = setTimeout(() => void loadProjectPaths(event.target.value), 150);
});
elements.projectForm.addEventListener("submit", async (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  const path = new FormData(elements.projectForm).get("path");
  try {
    await flushPendingSave(false);
    await api("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    location.reload();
  } catch (error) {
    showToast(`Unable to add project: ${error.message}`);
  }
});
elements.copyReview.addEventListener("click", copyReview);
elements.sidebarToggle.addEventListener("click", () => setSidebarOpen(elements.sidebarToggle.getAttribute("aria-expanded") !== "true"));
elements.sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
elements.commitList.addEventListener("click", (event) => {
  if (event.target.closest(".commit-card")) setSidebarOpen(false);
});
elements.commitList.addEventListener("scroll", () => {
  if (elements.commitList.scrollTop + elements.commitList.clientHeight >= elements.commitList.scrollHeight - 240) {
    void loadMoreCommits();
  }
});
elements.reviewPane.addEventListener("scroll", scheduleVirtualDiff, { passive: true });
elements.reviewPane.addEventListener("focusin", () => {
  if (elements.sidebarToggle.offsetWidth) setSidebarOpen(false);
});
elements.diffZoom.addEventListener("input", updateDiffZoomValue);
elements.diffZoom.addEventListener("change", () => {
  if (state.diffZoom === elements.diffZoom.valueAsNumber) return;
  const virtual = state.virtualDiff;
  const viewport = captureDiffViewport();
  state.diffZoom = elements.diffZoom.valueAsNumber;
  updateDiffZoomValue();
  applyDiffZoom();
  if (virtual?.container?.isConnected) {
    disposeVirtualDiff();
    virtual.container.remove();
    renderVirtualDiff(virtual.files);
    restoreDiffViewport(viewport);
  }
  try {
    localStorage.setItem(diffZoomKey, String(state.diffZoom));
  } catch (_) {
    // Zoom still works for the current page.
  }
});
elements.openDiffSearch.addEventListener("click", openDiffSearch);
elements.diffSearchInput.addEventListener("input", () => {
  const query = elements.diffSearchInput.value.toLowerCase();
  if (query === state.diffSearch) return;
  state.diffSearch = query;
  state.diffMatchIndex = 0;
  renderDiff();
  revealDiffMatch();
});
elements.diffSearchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  moveDiffMatch(1);
});
elements.previousDiffMatch.addEventListener("click", () => moveDiffMatch(-1));
elements.closeDiffSearch.addEventListener("click", () => {
  closeDiffSearch();
  elements.openDiffSearch.focus();
});
elements.diffSearchForm.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    elements.closeDiffSearch.click();
  } else if (event.target === elements.diffSearchInput && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    moveDiffMatch(event.shiftKey ? -1 : 1);
  }
});
elements.fileSearch.addEventListener("input", () => {
  state.fileSearch = elements.fileSearch.value;
  renderFiles();
});
enableSplitResize(elements.commitFileResizer, "commitListHeight", 160, 800);
elements.openSettings.addEventListener("click", () => {
  fillSettingsForm(state.settings);
  elements.settingsDialog.showModal();
});
elements.settingsForm.addEventListener("input", updateSettingOutputs);
elements.settingsForm.addEventListener("submit", async (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  const previousContext = state.settings.contextLines;
  const previousCollapseViewed = state.settings.collapseViewed;
  const settings = readSettingsForm();
  try {
    await api("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    state.settings = settings;
    applySettings();
    elements.settingsDialog.close();
    if (state.commit && previousContext !== settings.contextLines) await selectCommit(state.commit.hash);
    else if (state.commit && previousCollapseViewed !== settings.collapseViewed) renderDiff();
    showToast("Settings saved");
  } catch (error) {
    showToast(`Unable to save settings: ${error.message}`);
  }
});
elements.resetSettings.addEventListener("click", () => fillSettingsForm(defaultSettings));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented && elements.sidebarToggle.offsetWidth &&
      elements.sidebarToggle.getAttribute("aria-expanded") === "true" && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    setSidebarOpen(false);
  }
  if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
      event.key.toLowerCase() === "f" && !elements.openDiffSearch.disabled &&
      !document.querySelector("dialog[open]")) {
    event.preventDefault();
    openDiffSearch();
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === "Enter") {
    event.preventDefault();
    copyReview();
  }
});
window.addEventListener("pagehide", () => {
  const pending = state.pendingSave || state.activeSave;
  if (!pending) return;
  const body = JSON.stringify({ comments: pending.comments, revision: state.revisions.get(pending.hash) });
  if (new Blob([body]).size > 60_000) return;
  fetch(`/api/comments/${encodeURIComponent(pending.hash)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-DiffNote-Project": state.projectID },
    body,
    keepalive: true,
  });
});
window.addEventListener("beforeunload", (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

const phoneLayout = matchMedia("(max-width: 480px)");
phoneLayout.addEventListener("change", (event) => arrangePhoneLayout(event.matches));
if (phoneLayout.matches) arrangePhoneLayout(true);
initialize();

async function loadProjectPaths(path) {
  const generation = ++state.pathRequestGeneration;
  try {
    const result = await api(`/api/directories?path=${encodeURIComponent(path)}`);
    if (generation !== state.pathRequestGeneration || !elements.projectDialog.open) return { home: path, directories: [] };
    elements.projectPathSuggestions.replaceChildren();
    for (const directory of result.directories || []) {
      elements.projectPathSuggestions.append(option(directory, directory));
    }
    return result;
  } catch (error) {
    if (generation !== state.pathRequestGeneration || !elements.projectDialog.open) return { home: path, directories: [] };
    showToast(`Unable to browse paths: ${error.message}`);
    return { home: path, directories: [] };
  }
}
