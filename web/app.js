"use strict";

const $ = (id) => document.getElementById(id);
const pages = ["Overview", "Campaigns", "Production", "Leads", "Approvals", "Proposals",
  "Finance", "Recaps", "Automation", "Integrations"];
const filters = ["All", "Pending", "Overdue", "Pending approval", "Changes required", "Completed"];
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const shortDate = (date) => dateFormat.format(new Date(date));
const scenarioDateFormat = new Intl.DateTimeFormat("en-US", {
  month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
});
let state;
let filter = "All";
let busy = false;

function node(tag, className, ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children);
  return element;
}

const paragraph = (text, style = "") => node("p", style, text);
const card = (title, ...children) => node("section", "card", node("h2", "", title), ...children);

function link(label, page, style = "button") {
  const element = node("a", style, label);
  element.href = "#" + page.toLowerCase();
  return element;
}

function control(label, handler, style = "") {
  const button = node("button", style, label);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

function notify(message, error = false) {
  $("feedback").textContent = message;
  $("feedback").className = error ? "error" : "";
}

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function run(action, extra = {}, onError = null, context = state?.persona.context, onSuccess = notify) {
  if (busy) return;
  busy = true;
  const trigger = document.activeElement;
  const calendarKey = trigger?.dataset.calendarKey;
  try {
    const result = await request("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Demo-Persona-Context": context ?? "" },
      body: JSON.stringify({ action, ...extra }),
    });
    state = result.state;
    if (action === "reset") {
      filter = "All";
      historyPage = 1;
      selectedLead = null;
      leadQuery = "";
      leadFilter = "All";
      resetCalendarDate();
      documentEdits.clear();
      documentSelections.clear();
      activeRecapsTab = "recap";
      openDocumentPanels.clear();
      documentPanelRoute = null;
      selectedDocumentReview = null;
    }
    render();
    if (calendarKey) {
      const agendaControls = $("content").querySelectorAll(
        '.agenda-filters [aria-pressed="true"], .agenda-status-picker select');
      const visibleFilter = [...agendaControls].find((control) => control.getClientRects().length);
      focusCalendarControl(calendarKey, visibleFilter || $("calendar-heading"));
    } else if (!trigger?.isConnected) {
      $("page-title").focus({ preventScroll: action.startsWith("document-") || action === "deadline-check" });
    }
    onSuccess(result.message);
    return true;
  } catch (error) {
    if (onError) onError(error.message);
    else notify(error.message, true);
    return false;
  } finally {
    busy = false;
  }
}

function campaignCard() {
  const campaign = state.campaign;
  return node("section", "card hero overview-campaign",
    paragraph(campaign.brand, "overview-campaign-brand"),
    node("h2", "", campaign.campaign),
    $("billboard").content.cloneNode(true),
    node("div", "overview-campaign-facts",
      node("div", "overview-campaign-value",
        paragraph(money.format(campaign.budget.amount), "metric"), paragraph("Campaign value", "support")),
      node("div", "overview-campaign-context",
        paragraph(campaign.markets.join(" and ")), paragraph(campaign.formats.join(" and ")))),
    link("Campaign details", "Campaigns"));
}

function svg(tag, attributes, text) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function legend(label, color) {
  return node("span", "", node("span", "swatch color-" + color), label);
}

function allocationChart(onOverview = false) {
  const total = state.allocation.reduce((sum, [, amount]) => sum + amount, 0);
  const heading = onOverview ? node("div", "overview-budget-total",
    paragraph(money.format(total), "metric"), paragraph("Planned allocation", "support")) :
    paragraph(money.format(total) + " planned allocation", "support");
  const section = card("Budget allocation", heading);
  if (onOverview) section.classList.add("overview-budget");
  const chart = svg("svg", { class: "budget-bar", viewBox: "0 0 300 12", preserveAspectRatio: "none", role: "img",
    "aria-label": "Planned budget: " + state.allocation.map(([name, amount]) =>
      name + " " + money.format(amount)).join(", ") });
  const rows = node("ul", "rows budget-rows");
  let offset = 0;
  state.allocation.forEach(([label, amount], index) => {
    const width = 300 * amount / total;
    chart.append(svg("rect", { x: offset, y: 0, width, height: 12, class: "color-" + index }));
    offset += width;
    rows.append(node("li", "", legend(label, index), node("span", "budget-amount",
      node("strong", "", money.format(amount)),
      node("small", "", percentFormat.format(100 * amount / total) + "%"))));
  });
  section.append(chart, rows);
  return section;
}

function historyRows(entries, format) {
  return entries.length
    ? node("ul", "rows", ...entries.slice().reverse().map(format))
    : paragraph("No activity recorded yet.", "empty");
}

function hasOverdueArtwork(entry) {
  return entry?.action === "Deadline check" && (
    entry.result === "Generated one simulated Slack alert and one simulated Gmail draft." ||
    entry.result === "Artwork outputs already generated for this scenario.");
}

async function runDeadlineCheck() {
  if (!(await run("deadline-check"))) return;
  const entry = state.executions.at(-1);
  if (!hasOverdueArtwork(entry)) return;
  if (location.hash !== "#automation") {
    history.pushState(null, "", "#automation");
    render();
  }
  const panel = $("deadline-execution-" + (state.executions.length - 1));
  if (panel) {
    panel.open = true;
    panel.firstElementChild.focus();
  }
}

function executionHistory(limit) {
  let outputOffset = 0;
  const executions = state.executions.map((entry, index) => {
    const start = outputOffset;
    outputOffset += entry.generated;
    return { entry, index, start };
  });
  const entries = limit ? executions.slice(-limit) : executions;
  return historyRows(entries, ({ entry, index, start }) => {
    const header = node("span", "execution-disclosure-header",
      node("span", "execution-disclosure-outcome", node("strong", "", entry.action),
        node("span", "support", entry.result)),
      node("span", "support execution-disclosure-meta", exactTime(entry.at),
        node("span", "", entry.generated + (entry.generated === 1 ? " output" : " outputs"))));
    if (entry.action !== "Deadline check") return node("li", "", header);
    const outputs = state.outputs.slice(start, start + entry.generated);
    const artwork = state.tasks.find((task) => task.id === "artwork");
    const due = artwork ? " · deadline " + fullDate(artwork.due) : "";
    const body = outputs.length ? outputs.map((output) =>
      node("section", "", node("h3", "", output.channel + " · " + output.label),
        paragraph(output.body, "output"))) : [paragraph(hasOverdueArtwork(entry) ?
      "Artwork was overdue at this check" + due + ". Duplicate alerts and drafts were suppressed." :
      entry.result, "support")];
    const key = "deadline-execution-" + index;
    const panel = disclosure(key, header, ...body);
    panel.id = key;
    return node("li", "execution-disclosure-row", panel);
  });
}

function automationCenter(showHistory = false) {
  const overdue = state.tasks.filter((task) => task.days_overdue > 0);
  const action = control("Run deadline check", runDeadlineCheck, "primary deadline-action");
  action.disabled = !state.tasks.length;
  const explanation = overdue.length ?
    paragraph(overdue.length + (overdue.length === 1 ? " overdue milestone" : " overdue milestones"), "warning") :
    paragraph(state.tasks.length ? "No overdue milestones." : "Simulate a signed deal to check deadlines.", "empty");
  const details = node("div", "automation-center-details",
    ...(overdue.length ? [node("ul", "rows", ...overdue.map((task) => node("li", "",
      node("strong", "", task.name),
      node("span", "warning", shortDate(task.due) + " · " + task.days_overdue +
        (task.days_overdue === 1 ? " day overdue" : " days overdue")))))] : []),
    ...(showHistory ? [] : [executionHistory(2)]));
  return node("section", "card automation-center",
    node("h2", "", "Automation center"),
    explanation,
    node("div", "header-actions automation-center-actions", action,
      ...(showHistory ? [] : [link("Execution history", "Automation", "button automation-history-link")])),
    details);
}

function overview() {
  const analytics = workflowAnalytics();
  return node("div", "stack overview-workspace", campaignCard(), analyticsBoard(analytics), automationCenter());
}

function automation() {
  return node("div", "stack automation-workspace", automationCenter(true), automationAnalytics(workflowAnalytics()),
    card("Execution history", executionHistory()),
    outreachActivity(), documentActivity());
}

function render() {
  closeMilestonePopup();
  const current = pages.find((page) => "#" + page.toLowerCase() === location.hash) || "Overview";
  for (const anchor of $("navigation").children) {
    if (anchor.textContent === current) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
  $("page-title").textContent = current === "Overview" ? "Campaign overview" : current;
  $("page-title").classList.toggle("workspace-page-title", current === "Leads");
  $("page-title").classList.toggle("overview-page-title", current === "Overview");
  if (!state) return;
  personaSelect.disabled = false;
  personaSelect.value = state.persona.name;
  updateNotificationBell();
  $("scenario").textContent = "Fictional demo · " + scenarioDateFormat.format(new Date(state.scenario_date));
  const views = {
    Overview: overview,
    Campaigns: campaigns,
    Production: production,
    Leads: leadsWorkspace,
    Approvals: approvals,
    Proposals: () => documentWorkspace(["proposal"]),
    Finance: () => documentWorkspace(["invoice", "reminder"]),
    Recaps: recapsWorkspace,
    Automation: automation,
    Integrations: () => card("External services",
      paragraph("Workflow outputs are simulated locally.", "support"),
      node("ul", "rows", ...state.integrations.map((service) =>
        node("li", "", service, node("span", "integration-state", "Not configured"))))),
  };
  if (documentPanelRoute === current) {
    for (const panel of $("content").querySelectorAll("details[data-document-panel]")) {
      openDocumentPanels.set(panel.dataset.documentPanel, panel.open);
    }
  } else {
    openDocumentPanels.clear();
    documentPanelRoute = current;
  }
  $("content").replaceChildren(views[current]());
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const button = $("theme");
  const lightNext = theme === "dark";
  const label = lightNext ? "Switch to light theme" : "Switch to dark theme";
  const icon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  icon.append(svg("path", { d: lightNext
    ? "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z"
    : "M21 14a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z" }));
  button.replaceChildren(icon);
  button.setAttribute("aria-label", label);
  button.title = label;
}
try { setTheme(localStorage.getItem("fieldframe-theme") === "light" ? "light" : "dark"); }
catch { setTheme("dark"); }
$("theme").onclick = () => {
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  setTheme(theme);
  try { localStorage.setItem("fieldframe-theme", theme); } catch { /* Theme remains active for this page. */ }
};

$("navigation").append(...pages.map((page) => link(page, page, "")));
window.addEventListener("hashchange", () => {
  if (workspaceDrawer.open) workspaceDrawer.close("navigation");
  render();
  $("page-title").focus();
});
$("demo-controls").onclick = () => $("demo-panel").showModal();
$("signed").onclick = () => { $("demo-panel").close(); run("signed-deal"); };
$("reset").onclick = () => {
  $("demo-panel").close();
  $("reset-panel").returnValue = "";
  $("reset-panel").showModal();
};
$("reset-panel").addEventListener("close", () => {
  $("demo-controls").focus();
  if ($("reset-panel").returnValue === "confirm") run("reset", { confirmed: true });
});

async function load() {
  try {
    state = await request("/api/state");
    $("demo-controls").disabled = false;
    render();
  } catch (error) {
    notify(error.message, true);
    $("content").replaceChildren(control("Retry loading campaign", load));
  }
}
// Immutable daily agency-demo records beginning February 7. Each row contains
// milestone events, successful workflow executions, and failed workflow executions.
const historicalStart = "2026-02-07";
const historicalDays = Object.freeze([
  [1,0,0], [0,0,0], [3,2,0], [4,2,0], [6,3,1], [3,2,0],
  [4,2,0], [1,1,0], [0,0,0], [2,2,0], [5,3,0], [7,4,1],
  [5,3,0], [3,2,0], [0,1,0], [1,0,0], [4,3,0], [5,4,0],
  [8,4,1], [7,4,0], [4,3,0], [2,0,0], [0,0,0], [3,3,0],
  [6,4,0], [8,5,1], [4,4,0], [3,2,0], [1,1,0], [0,0,0],
  [4,2,0], [6,4,0], [8,5,1], [6,4,0], [4,2,0], [2,1,0],
  [1,0,0], [3,2,0], [5,3,0], [9,4,1], [7,4,0], [4,3,0],
  [1,1,0], [0,0,0], [6,3,0], [7,5,0], [10,6,1], [8,5,0],
  [5,3,0], [2,1,0], [1,0,0], [5,3,0], [8,5,1], [11,7,0],
  [7,5,0], [6,4,0], [1,2,0], [0,0,0], [7,5,1], [9,6,0],
].map(Object.freeze));

const datesWithYear = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});
const percentFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const shiftDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const fullDate = (day) => datesWithYear.format(new Date(day));
let period = 14;

const recordedDays = new Map(historicalDays.map(([milestones, succeeded, failed], index) => {
  const day = shiftDate(historicalStart, index);
  return [day, Object.freeze({ id: "agency-demo-" + day, milestones, succeeded, failed })];
}));

function workflowAnalytics() {
  const daily = Array.from({ length: period * 2 }, (_, index) => {
    const day = shiftDate(state.scenario_date, index - period * 2 + 1);
    const history = recordedDays.get(day);
    // Execution entries are written only after the simulated action finishes.
    // Rejected requests are logged separately and are unavailable in this response.
    const localRuns = day === state.scenario_date ? state.executions.length : 0;
    const localMilestones = state.history.filter((event) => event.scenario_date === day).length;
    const milestones = (history?.milestones ?? 0) + localMilestones;
    const succeeded = (history?.succeeded ?? 0) + localRuns;
    const failed = history?.failed ?? 0;
    return { day, milestones, succeeded, failed, local: localRuns + localMilestones,
      executions: succeeded + failed, total: milestones + succeeded + failed };
  });
  const current = daily.slice(period);
  const previous = daily.slice(0, period);
  const sum = (rows, key) => rows.reduce((total, day) => total + day[key], 0);
  return { current, previous, total: sum(current, "total"), prior: sum(previous, "total"),
    local: sum(current, "local"), succeeded: sum(current, "succeeded"), failed: sum(current, "failed") };
}

function periodControls() {
  const group = node("div", "period-controls", ...[7, 14, 30].map((days) => {
    const button = control(days + "D", () => {
      period = days;
      render();
      $("content").querySelector('[data-period][aria-pressed="true"]').focus();
    });
    button.dataset.period = days;
    button.setAttribute("aria-pressed", String(days === period));
    button.setAttribute("aria-label", "Last " + days + " scenario days");
    return button;
  }));
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Analytics period");
  return group;
}

function inspection(chart, points, label, describe, mark, inset = 0, showDate = false) {
  const slider = node("input", "day-slider");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(points.length - 1);
  slider.step = "1";
  slider.setAttribute("aria-label", label + " day");
  const detail = node("p", "inspection");
  const selectedDate = node("p", "inspection-date");
  function show(index) {
    slider.value = String(index);
    detail.textContent = describe(points[index], index);
    if (showDate) selectedDate.textContent = fullDate(points[index].day);
    slider.setAttribute("aria-valuetext", showDate ?
      selectedDate.textContent + " · " + detail.textContent : detail.textContent);
    mark(index);
  }
  function point(event) {
    const bounds = chart.getBoundingClientRect();
    const ratio = ((event.clientX - bounds.left) / bounds.width - inset) / (1 - 2 * inset);
    show(Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))));
  }
  chart.addEventListener("pointermove", point);
  chart.addEventListener("pointerdown", point);
  slider.addEventListener("input", () => show(Number(slider.value)));
  show(points.length - 1);
  return node("div", "chart-inspector", ...(showDate ? [selectedDate] : []), detail, slider);
}

function dateAxis(rows, inset, compact = false) {
  const last = rows.length - 1;
  const ticks = compact ? [0, Math.floor(last / 2), last] :
    [0, 1, 2, 3, 4].map((step) => Math.round(last * step / 4));
  return node("div", "date-axis proportional-axis support", ...[...new Set(ticks)].map((index, tick) => {
    const position = inset + (1 - 2 * inset) * index / (last || 1);
    const label = node("span", "date-tick", shortDate(rows[index].day));
    label.style.setProperty("--tick-position", position * 100 + "%");
    if (!compact && tick % 2) label.classList.add("extra-tick");
    if (!index) label.classList.add("first-tick");
    if (index === last) label.classList.add("last-tick");
    return label;
  }));
}

function trendChart(data) {
  const { current, previous, total, prior } = data;
  const chart = svg("svg", { class: "trend-plot", viewBox: "0 0 600 140",
    preserveAspectRatio: "none", role: "img",
    "aria-label": "Daily workflow event counts. Solid line is the current period, dashed line is the previous period." });
  const gradient = svg("linearGradient", { id: "trend-fill", x1: "0", y1: "0", x2: "0", y2: "1" });
  gradient.append(svg("stop", { offset: "0%", class: "trend-fill-start" }),
    svg("stop", { offset: "100%", class: "trend-fill-end" }));
  const defs = svg("defs", {});
  defs.append(gradient);
  chart.append(defs);
  const tickStep = Math.max(1, Math.ceil(Math.max(...current.concat(previous).map((day) => day.total)) / 3));
  const x = (index) => 600 * (0.02 + 0.96 * index / (current.length - 1));
  const y = (value) => 132 - value * 122 / (tickStep * 3);
  const path = (rows) => rows.map((day, index) =>
    (index ? "L " : "M ") + x(index) + " " + y(day.total)).join(" ");
  [0, 1, 2, 3].forEach((tick) => chart.append(svg("line", {
    x1: 0, x2: 600, y1: y(tick * tickStep), y2: y(tick * tickStep), class: "plot-grid",
  })));
  chart.append(svg("path", { d: path(current) + " L " + x(current.length - 1) + " 132 L 12 132 Z",
    fill: "url(#trend-fill)" }),
    svg("path", { d: path(previous), class: "trend-line comparison" }),
    svg("path", { d: path(current), class: "trend-line" }));
  const guide = svg("line", { y1: 10, y2: 132, class: "plot-guide" });
  const point = svg("circle", { r: 3, class: "trend-marker" });
  chart.append(guide, point);
  const inspector = inspection(chart, current, "Workflow trend", (day, index) =>
    "Current " + day.total + " (" + day.local + " local) · " +
    fullDate(previous[index].day) + " · Previous " + previous[index].total, (index) => {
    guide.setAttribute("x1", x(index));
    guide.setAttribute("x2", x(index));
    point.setAttribute("cx", x(index));
    point.setAttribute("cy", y(current[index].total));
  }, 0.02, true);
  const change = prior ? (total - prior) * 100 / prior : null;
  const changeLabel = change === null ? "Change unavailable" :
    (change > 0 ? "+" : "") + percentFormat.format(change) + "% vs. previous";
  const labels = node("div", "trend-scale support", ...[3, 2, 1, 0].map((tick) =>
    node("span", "", String(tick * tickStep))));
  return node("section", "card trend-card",
    node("div", "section-head", node("h2", "", "Workflow activity trend"), periodControls()),
    node("div", "trend-summary",
      node("div", "", paragraph(String(total), "metric"), paragraph("Current-period events", "support")),
      node("div", "", paragraph(String(prior), "comparison-value"), paragraph("Previous-period events", "support")),
      paragraph(changeLabel, "change")),
    node("div", "trend-body", labels, node("div", "", chart, dateAxis(current, 0.02))),
    node("div", "legend support", node("span", "line-key", "Current period"),
      node("span", "line-key dashed", "Previous period")),
    inspector);
}

function activityBars(rows, primary, secondary, title, selected) {
  const width = rows.length * 12;
  const chart = svg("svg", { class: "activity-plot", viewBox: "0 0 " + width + " 64",
    preserveAspectRatio: "none", role: "img", "aria-label": title });
  const max = Math.max(1, ...rows.map((day) => day[primary] + day[secondary]));
  const groups = rows.map((day, index) => {
    const group = svg("g", {});
    let bottom = 62;
    [primary, secondary].forEach((key, color) => {
      const height = day[key] * 56 / max;
      bottom -= height;
      if (height) group.append(svg("rect", { x: index * 12 + 2, y: bottom, width: 8,
        height, rx: 2, class: "color-" + color }));
    });
    chart.append(group);
    return group;
  });
  const guide = svg("line", { x1: 0, x2: width, y1: 62, y2: 62, class: "plot-grid" });
  chart.prepend(guide);
  return { chart, mark(index) {
    groups[selected.index]?.classList.remove("selected-bar");
    groups[index].classList.add("selected-bar");
    selected.index = index;
  } };
}

function campaignActivity(data) {
  const outcomes = data.succeeded + data.failed;
  const rate = outcomes ? percentFormat.format(data.succeeded * 100 / outcomes) + "% successful" :
    "Success rate unavailable";
  const { chart, mark } = activityBars(data.current, "milestones", "executions",
    "Daily stacked bars for milestone changes and workflow executions.", {});
  return card("Campaign activity",
    node("div", "activity-summary", node("div", "", paragraph(String(data.total), "metric"),
      paragraph("Workflow events", "support")), paragraph(rate, "change")),
    paragraph(data.local + " local events · " + (data.total - data.local) + " fictional historical", "support"),
    chart, dateAxis(data.current, 0.5 / data.current.length),
    node("div", "legend support", legend("Milestone changes", 0), legend("Executions", 1)),
    inspection(chart, data.current, "Campaign activity", (day) =>
      "Milestone changes " + day.milestones + "; executions " + day.executions +
      " (" + day.local + " local events total)", mark, 0.5 / data.current.length, true));
}

function segmentedProductionDial(tones, value) {
  const gauge = svg("svg", { viewBox: "0 0 216 116", "aria-hidden": "true" });
  const point = (angle) => [108 - 94 * Math.cos(angle), 105 - 94 * Math.sin(angle)].join(" ");
  const slots = tones.length || 8;
  const step = Math.PI / slots;
  for (let index = 0; index < slots; index++) {
    const tone = tones[index];
    gauge.append(svg("path", {
      d: "M " + point((index + 0.2) * step) + " A 94 94 0 0 1 " +
        point((index + 0.8) * step),
      class: "completion-gauge-segment" + (tone ? " " + tone : ""),
    }));
  }
  return node("div", "completion-dial",
    node("div", "completion-dial-face", gauge, paragraph(value, "completion-gauge-value metric")),
    node("div", "completion-gauge-endpoints support", node("span", "", "0%"), node("span", "", "100%")));
}

function productionGauge() {
  const tasks = state.tasks;
  const total = tasks.length;
  const count = tasks.filter((task) => task.status === "Completed").length;
  const dial = segmentedProductionDial(
    tasks.map((task) => task.status === "Completed" ? "is-complete" : task.days_overdue > 0 ? "is-overdue" : ""),
    total ? percentFormat.format((count / total) * 100) + "%" : "—");
  const stateCopy = total ?
    paragraph(count + " of " + total + " milestones completed") :
    node("div", "production-awaiting", node("h3", "", "Awaiting milestones"),
      paragraph("Production progress will appear once milestones are initialized."));
  return node("section", "card overview-completion",
    node("h2", "", "Production completion"), dial, node("div", "completion-caption", stateCopy),
    node("footer", "", link("Production schedule", "Production")));
}

function automationAnalytics(data, onOverview = false) {
  const { chart, mark } = activityBars(data.current, "succeeded", "failed",
    "Daily stacked bars for workflow execution outcomes in the selected period.", {});
  const description = paragraph(period + " scenario days · Fictional historical and recorded local demo outcomes", "support");
  const metrics = onOverview ? statList([
    ["Successful executions", String(data.succeeded)],
    ["Failed executions", String(data.failed)],
    ["Local simulated outputs", String(state.outputs.length)],
  ], "overview-outcomes") : node("ul", "rows analytics-stats",
      node("li", "", "Successful executions", node("strong", "", String(data.succeeded))),
      node("li", "", "Failed executions", node("strong", "", String(data.failed))),
      node("li", "", "Local simulated outputs", node("strong", "", String(state.outputs.length))));
  return card("Automation analytics", description, metrics,
    chart, dateAxis(data.current, 0.5 / data.current.length, !onOverview),
    node("div", "legend support", legend("Successful", 0), legend("Failed", 1)),
    inspection(chart, data.current, "Automation outcomes", (day) =>
      onOverview ? "Successful " + day.succeeded + " · Failed " + day.failed :
        fullDate(day.day) + " · Successful " + day.succeeded + "; failed " + day.failed,
      mark, 0.5 / data.current.length, onOverview));
}

function analyticsBoard(data) {
  return node("section", "stack", node("div", "section-head",
    node("h2", "", "Campaign analytics"),
    paragraph("Fictional history + local demo activity · Scenario dates shown; execution history uses UTC.", "support")),
    node("div", "analytics-bento", trendChart(data), campaignActivity(data),
      productionGauge(), allocationChart(true), automationAnalytics(data, true)));
}

// Campaign and production workspaces use only the current scenario response.
function productionSummary() {
  const ordered = [...state.tasks].sort((a, b) => a.due.localeCompare(b.due));
  const completed = ordered.filter((task) => task.status === "Completed").length;
  const overdue = ordered.filter((task) => task.days_overdue > 0);
  const upcoming = ordered.filter((task) => task.status !== "Completed" && !task.days_overdue);
  const total = ordered.length;
  const status = !total ? "Awaiting signed deal" : completed === total ? "Production complete" :
    overdue.length ? "Overdue work" : "Production in progress";
  return { ordered, completed, overdue, upcoming, total, status,
    outstanding: overdue.concat(upcoming), ratio: total ? completed / total : 0 };
}

function statList(entries, style) {
  return node("dl", style, ...entries.map(([label, value]) =>
    node("div", "", node("dt", "support", label), node("dd", "", value))));
}

function exactTime(value) {
  const time = node("time", "support", value.replace("T", " ").replace(/(?:Z|\+00:00)$/, " UTC"));
  time.dateTime = value;
  return time;
}

function completionLabel(entry) {
  return entry.name + " · " + historyAction(entry, false);
}

function workspaceActivity(entries, emptyText) {
  return entries.length ? node("ol", "workspace-activity", ...entries.map((entry) =>
    node("li", "", node("div", "", node("strong", "", entry.label),
      ...(entry.detail ? [paragraph(entry.detail, "support")] : [])), exactTime(entry.at))))
    : paragraph(emptyText, "empty");
}

function campaignResources() {
  const title = node("h2", "", "Creative artwork");
  title.id = "creative-preview-title";
  const preview = node("dialog", "creative-dialog", title,
    $("billboard").content.cloneNode(true));
  preview.setAttribute("aria-labelledby", title.id);
  const close = node("button", "", "Close preview");
  preview.append(node("form", "", close));
  preview.lastElementChild.method = "dialog";
  const installComplete = state.tasks.some((task) => task.id === "install" && task.status === "Completed");
  const available = node("li", "", node("div", "", node("strong", "", "Creative artwork"),
    paragraph("Fictional billboard illustration", "support")),
    control("Preview artwork", () => preview.showModal()));
  function resource(kind, title) {
    const record = documentRecords()[kind];
    return node("li", "", node("div", "", node("strong", "", title),
      paragraph(record ? displayDocumentStatus(record) : "Not yet prepared", "support")),
      ...(record ? [link("Open " + title.toLowerCase(), documentTypes[kind].page)] : []));
  }
  return card("Campaign resources", node("ul", "rows", available,
    resource("proposal", "Campaign proposal"),
    node("li", "", node("strong", "", "Installation photography"),
      paragraph(installComplete ? "See approved evidence in Production" : "Awaiting installation", "support")),
    resource("recap", "Campaign recap")), preview);
}

function campaigns() {
  const campaign = state.campaign;
  const progress = productionSummary();
  const priority = progress.outstanding[0];
  const profile = node("section", "card campaign-profile",
    node("div", "campaign-profile-copy",
      paragraph(campaign.brand, "campaign-profile-client"),
      node("h2", "", campaign.campaign),
      paragraph("Outdoor advertising campaign", "campaign-profile-description"),
      paragraph(progress.status, progress.overdue.length ? "campaign-status warning" : "campaign-status")),
    node("figure", "creative-preview", $("billboard").content.cloneNode(true)));
  const facts = statList([
    ["Campaign value", money.format(campaign.budget.amount)],
    ["Duration", campaign.duration_weeks + " weeks"],
    ["Markets", campaign.markets.join(" and ")],
    ["Advertising formats", campaign.formats.join(" and ")],
  ], "card workspace-stats campaign-facts");
  const brief = node("section", "card campaign-brief",
    node("header", "", node("h2", "", "Campaign brief"), paragraph("Fictional campaign brief", "support")),
    node("section", "campaign-brief-section", node("h3", "", "Campaign overview"),
      paragraph("Outdoor advertising supports the spring collection in both target markets.")),
    node("section", "campaign-brief-section", node("h3", "", "Objectives and approach"),
      paragraph("Introduce the collection and increase brand visibility through outdoor placements. "
        + "Billboards provide broad exposure and wild postings reinforce the campaign at street level.")),
    node("section", "campaign-brief-section", node("h3", "", "Expected deliverables"),
      node("ul", "deliverables", ...[
        "Billboard placements", "Wild postings", "Production and installation coordination",
        "Installation photography", "Campaign recap",
      ].map((text) => node("li", "", text)))));

  const segments = node("div", "campaign-progress-segments", ...progress.ordered.map((task) =>
    node("span", task.status === "Completed" ? "is-complete" : "")));
  segments.setAttribute("aria-hidden", "true");
  const status = node("section", "card campaign-production", node("h2", "", "Production status"),
    progress.total ? node("div", "campaign-production-body",
      node("div", "campaign-completion",
        paragraph(percentFormat.format(progress.ratio * 100) + "%", "metric"),
        paragraph(progress.completed + " of " + progress.total + " milestones completed"),
        segments),
      statList([["Overdue", String(progress.overdue.length)], ["Upcoming", String(progress.upcoming.length)]],
        "workspace-stats status-counts"),
      priority ? node("section", "priority-deadline", node("h3", "", "Priority deadline"),
        node("strong", "", priority.name),
        node("div", "campaign-deadline-meta", paragraph("Due " + fullDate(priority.due), "support"),
          paragraph(priority.status, priority.days_overdue ? "warning" : "support")))
        : paragraph("No outstanding deadlines.", "support"))
      : paragraph("Simulate a signed deal in Demo controls to initialize milestones.", "empty"),
    node("footer", "campaign-production-footer", link("View production", "Production")));
  const localActivity = state.executions.map((entry) =>
    ({ label: entry.action, detail: entry.result, at: entry.at }))
    .concat(state.history.map((entry) => ({ label: completionLabel(entry), at: entry.at, detail: [entry.actor, entry.reason].filter(Boolean).join(" · ") })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5);
  return node("div", "stack campaigns-workspace", profile, facts,
    node("div", "campaign-workspace-grid campaign-brief-row", brief, status),
    node("div", "campaign-workspace-grid", allocationChart(), campaignResources()),
    card("Campaign activity", paragraph("Current local scenario · Actual UTC timestamps", "support"),
      workspaceActivity(localActivity, "No local campaign activity recorded yet.")));
}

function productionProgress(progress) {
  const icon = (path) => {
    const image = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
    image.append(svg("path", { d: path }));
    return image;
  };
  const dial = segmentedProductionDial(
    Array.from({ length: progress.total }, (_, index) => index < progress.completed ? "is-complete" : ""),
    progress.total ? percentFormat.format(progress.ratio * 100) + "%" : "—");

  const metric = (label, count, hint, tone, path) => node("div", "progress-stat " + tone,
    node("dt", "", icon(path), label), node("dd", "", String(count).padStart(2, "0")),
    node("dd", "support", hint));
  const overdue = progress.overdue.length;
  const upcoming = progress.upcoming.length;
  return node("section", "card production-progress",
    node("div", "section-head progress-title", node("h2", "", "Production progress"),
      icon("M4 17a8 8 0 0 1 16 0 M12 17l4-5")),
    node("div", "progress-body", dial,
      paragraph(progress.total ? progress.completed + " of " + progress.total + " completed" :
        "No milestones initialized", "completion-caption support")),
    node("dl", "workspace-stats progress-counts",
      metric("Overdue", overdue, overdue ? "Requires attention" : "No overdue milestones", "overdue-metric",
        "M12 8v4l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"),
      metric("Upcoming", upcoming, upcoming ? "Scheduled milestones" : "No upcoming milestones", "upcoming-metric",
        "M5 5h14v15H5z M5 10h14 M9 3v4 M15 3v4")));
}

function milestoneTone(task) {
  return task.status === "Completed" ? "positive" : task.days_overdue > 0 ? "warning" : "";
}

function production() {
  const progress = productionSummary();
  const campaign = state.campaign;
  const context = node("div", "production-context",
    node("strong", "", campaign.brand + " · " + campaign.campaign),
    paragraph(progress.total ? fullDate(progress.ordered[0].due) + " – " +
      fullDate(progress.ordered.at(-1).due) : "Schedule not initialized", "support"),
    paragraph(progress.status, progress.overdue.length ? "warning" : "support"));
  const upcoming = progress.outstanding.slice(0, 3);
  return node("div", "stack production-workspace", context,
    node("div", "production-layout production-view-" + calendar.view.toLowerCase(),
      node("div", "production-summary", productionProgress(progress),
      card("Next outstanding work", upcoming.length ? node("ul", "rows next-work", ...upcoming.map((task) =>
        node("li", "", node("strong", "", task.name), paragraph(
          shortDate(task.due) + " · " + task.status, milestoneTone(task) || "support"))))
        : paragraph(progress.total ? "No outstanding milestones." : "No milestones scheduled yet.", "empty"))),
      productionCalendar(progress.ordered)),
    completionHistory());
}

const calendar = {
  view: window.matchMedia("(max-width: 680px)").matches ? "Agenda" : "Month",
  anchor: null,
  selected: null,
};
const calendarMonthLabel = new Intl.DateTimeFormat("en-US", {
  month: "long", year: "numeric", timeZone: "UTC",
});
const calendarWeekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function resetCalendarDate() {
  calendar.anchor = state.scenario_date;
  calendar.selected = state.scenario_date;
}

function monthStart(date, offset = 0) {
  const value = new Date(date);
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + offset);
  return value.toISOString().slice(0, 10);
}

function weekStart(date) {
  return shiftDate(date, -((new Date(date).getUTCDay() + 6) % 7));
}

function focusCalendarControl(key, fallback = $("calendar-heading")) {
  const button = [...$("content").querySelectorAll("[data-calendar-key]")]
    .find((item) => item.dataset.calendarKey === key);
  (button || fallback || $("page-title")).focus({ preventScroll: true });
}

function calendarButton(label, key, handler, style = "") {
  const button = control(label, handler, style);
  button.dataset.calendarKey = key;
  return button;
}

function updateCalendar(key) {
  const scroller = $("calendar-scroll");
  const scrollLeft = scroller?.scrollLeft ?? 0;
  render();
  if ($("calendar-scroll")) $("calendar-scroll").scrollLeft = scrollLeft;
  if (key) focusCalendarControl(key);
  else $("calendar-heading").focus();
}

function calendarEvent(task, showDetails) {
  const tone = task.status.toLowerCase().replaceAll(" ", "-");
  const glyph = task.status === "Completed" ? "✓" : task.status === "Pending approval" ? "◷" :
    task.status === "Changes required" ? "↺" : task.days_overdue ? "!" : "○";
  const symbol = node("span", "calendar-event-symbol", glyph);
  symbol.setAttribute("aria-hidden", "true");
  const event = calendarButton("", "event-" + task.id, () => {
    openMilestonePopup(task, event);
  }, "calendar-event event-" + tone);
  event.append(symbol, node("span", "calendar-event-copy", node("strong", "", task.name),
    ...(showDetails ? [node("small", "", task.role + " · " + displayApprovalStatus(task.status))] : [])));
  event.setAttribute("aria-label", task.name + ", " + fullDate(task.due) + ", " +
    task.role + ", " + displayApprovalStatus(task.status));
  event.setAttribute("aria-haspopup", "dialog");
  event.setAttribute("aria-expanded", "false");
  return event;
}

function calendarGrid(start, end, events, month, week) {
  const labels = node("div", "calendar-weekdays",
    ...calendarWeekdays.map((name) => node("span", "", name)));
  const days = node("div", "calendar-days");
  for (let date = start; date <= end; date = shiftDate(date, 1)) {
    const selected = date === calendar.selected;
    const today = date === state.scenario_date;
    const adjacent = !week && date.slice(0, 7) !== month;
    const dateButton = calendarButton(String(new Date(date).getUTCDate()), "date-" + date, () => {
      calendar.selected = date;
      updateCalendar("date-" + date);
    }, "calendar-date");
    dateButton.setAttribute("aria-label", fullDate(date) + (today ? ", scenario date" : "") +
      ", " + (events.get(date)?.length ?? 0) + " milestones");
    dateButton.setAttribute("aria-pressed", String(selected));
    if (week) {
      const weekday = calendarWeekdays[(new Date(date).getUTCDay() + 6) % 7];
      dateButton.prepend(node("span", "calendar-mobile-weekday", weekday + " "));
    }
    if (today) dateButton.setAttribute("aria-current", "date");
    const cell = node("div", "calendar-day" + (adjacent ? " adjacent" : "") +
      (selected ? " selected-day" : "") + (today ? " scenario-day" : ""), dateButton,
      ...(events.get(date) ?? []).map((task) => calendarEvent(task, week)));
    days.append(cell);
  }
  const scroller = node("div", "calendar-scroll", node("div", "calendar-grid" +
    (week ? " calendar-week" : ""), labels, days));
  scroller.id = "calendar-scroll";
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", (week ? "Week" : "Month") + " calendar");
  return scroller;
}

function calendarAgenda(events, start, end) {
  const controls = node("div", "filters agenda-filters", ...filters.map((name) => {
    const key = "agenda-filter-" + name;
    const button = calendarButton(name, key, () => {
      filter = name;
      updateCalendar(key);
    });
    button.setAttribute("aria-pressed", String(name === filter));
    return button;
  }));
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Filter milestones by status");
  const select = node("select", "", ...filters.map((name) => node("option", "", name)));
  select.value = filter;
  select.dataset.calendarKey = "agenda-status";
  select.addEventListener("change", () => {
    filter = select.value;
    updateCalendar(select.dataset.calendarKey);
  });
  const statusPicker = node("label", "agenda-status-picker", node("span", "", "Milestone status"), select);

  const groups = [...events].filter(([day]) => day >= start && day <= end);
  const visible = groups.flatMap(([date, tasks]) => {
    const matches = tasks.filter((task) => filter === "All" || task.status === filter ||
      (filter === "Overdue" && task.days_overdue > 0));
    if (!matches.length) return [];
    const label = node("h3", "", fullDate(date) + (date === state.scenario_date ? " · Scenario date" : ""));
    return [node("section", "agenda-day", label, node("ul", "",
      ...matches.map((task) => node("li", "", calendarEvent(task, true)))))];
  });
  if (!visible.length) visible.push(paragraph(groups.length ? "No milestones match this filter." :
    "No production milestones are scheduled this month.", "empty"));
  return node("div", "calendar-agenda", controls, statusPicker, ...visible);
}

function calendarDetails(events) {
  if (events.has(calendar.selected)) return [];
  return [node("section", "calendar-detail", node("h3", "", fullDate(calendar.selected)),
    paragraph("No milestones on this date.", "support"))];
}

function productionCalendar(tasks) {
  if (!calendar.anchor) resetCalendarDate();
  const week = calendar.view === "Week";
  const first = monthStart(calendar.anchor);
  const last = shiftDate(monthStart(calendar.anchor, 1), -1);
  const start = week ? weekStart(calendar.anchor) : weekStart(first);
  const end = week ? shiftDate(start, 6) : shiftDate(weekStart(last), 6);
  const events = new Map();
  for (const task of tasks) {
    if (!events.has(task.due)) events.set(task.due, []);
    events.get(task.due).push(task);
  }

  function move(direction, key) {
    calendar.anchor = week ? shiftDate(calendar.anchor, direction * 7) :
      monthStart(calendar.anchor, direction);
    calendar.selected = calendar.anchor;
    updateCalendar(key);
  }
  const title = node("h2", "calendar-month", calendarMonthLabel.format(new Date(calendar.anchor)));
  title.id = "calendar-heading";
  title.tabIndex = -1;
  const previous = calendarButton("‹", "previous", () => move(-1, "previous"));
  const next = calendarButton("›", "next", () => move(1, "next"));
  previous.setAttribute("aria-label", "Previous " + (week ? "week" : "month"));
  next.setAttribute("aria-label", "Next " + (week ? "week" : "month"));
  const today = calendarButton("Today", "today", () => {
    resetCalendarDate();
    updateCalendar("today");
  });
  today.setAttribute("aria-label", "Today, fictional scenario date " + fullDate(state.scenario_date));
  const views = node("div", "calendar-views");
  views.setAttribute("role", "group");
  views.setAttribute("aria-label", "Calendar view");
  for (const view of ["Month", "Week", "Agenda"]) {
    const button = calendarButton(view, "view-" + view, () => {
      if (view === "Week" && calendar.view !== "Week") {
        calendar.anchor = calendar.selected;
      } else if (view !== "Week" && monthStart(calendar.selected) !== monthStart(calendar.anchor)) {
        calendar.selected = calendar.anchor;
      }
      calendar.view = view;
      updateCalendar("view-" + view);
    });
    button.setAttribute("aria-pressed", String(view === calendar.view));
    views.append(button);
  }
  const heading = node("div", "calendar-heading",
    node("div", "", paragraph("Production schedule", "support"), title,
      ...(week ? [paragraph(fullDate(start) + " – " + fullDate(end), "support")] : [])),
    node("div", "calendar-controls", node("div", "calendar-navigation", previous, today, next), views));
  const rangeHasEvents = [...events.keys()].some((day) => day >= start && day <= end);
  return node("section", "card production-calendar", heading,
    paragraph("Today follows the fictional scenario date · " + fullDate(state.scenario_date), "support calendar-scenario"),
    ...(calendar.view !== "Agenda" && !rangeHasEvents ? [paragraph(tasks.length ?
      "No production milestones in this view." :
      "Simulate a signed deal in Demo controls to schedule production milestones.", "support calendar-empty")] : []),
    ...(calendar.view === "Month" ? [paragraph("Scroll the calendar sideways to see all days.",
      "support calendar-scroll-hint")] : []),
    calendar.view === "Agenda" ? calendarAgenda(events, first, last) :
      calendarGrid(start, end, events, first.slice(0, 7), week),
    ...calendarDetails(events));
}

const historyPageSize = 20;
let historyPage = 1;

function completionHistory() {
  // Reverse append order first, so tied timestamps keep the newest recorded action first.
  const records = [...state.history].reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const pageCount = Math.max(1, Math.ceil(records.length / historyPageSize));
  historyPage = Math.min(historyPage, pageCount);
  const start = (historyPage - 1) * historyPageSize;
  const rows = records.slice(start, start + historyPageSize).map((entry) => ({
    label: completionLabel(entry),
    at: entry.at,
    detail: [entry.actor, entry.reason, entry.feedback ? "Approval feedback: " + entry.feedback : null]
      .filter(Boolean).join(" · "),
  }));

  const icon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  icon.append(svg("path", { d: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" }));
  const exportButton = control("", () => modal.showModal(), "history-export-button");
  exportButton.append(icon, "Export");
  const modal = historyExportDialog(records, state.campaign.campaign, exportButton);

  const pages = node("nav", "history-pages");
  pages.setAttribute("aria-label", "Completion history pages");
  const pageButton = (label, target, disabled = false) => {
    const button = control(label, () => {
      historyPage = target;
      section.replaceWith(completionHistory());
      $("completion-history").querySelector('[aria-current="page"]').focus({ preventScroll: true });
    });
    button.disabled = disabled;
    return button;
  };
  pages.append(pageButton("Previous", historyPage - 1, historyPage === 1));
  for (let page = 1; page <= pageCount && records.length; page++) {
    const button = pageButton(String(page), page);
    button.setAttribute("aria-label", "Page " + page);
    if (page === historyPage) button.setAttribute("aria-current", "page");
    pages.append(button);
  }
  pages.append(pageButton("Next", historyPage + 1, historyPage === pageCount));

  const footer = node("div", "history-footer",
    paragraph(records.length ? "Showing " + (start + 1) + "–" + (start + rows.length) +
      " of " + records.length : "Showing 0 of 0", "support"), pages);
  footer.firstElementChild.setAttribute("aria-live", "polite");
  const section = node("section", "card completion-history",
    node("div", "section-head", node("div", "", node("h2", "", "Completion history"),
      paragraph("Actual UTC timestamps", "support")), exportButton),
    workspaceActivity(rows, "No completions or reopenings recorded."), footer, modal);
  section.id = "completion-history";
  return section;
}

function csvCell(value) {
  const text = String(value ?? "");
  // A leading apostrophe prevents spreadsheet evaluation, including after whitespace.
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function historyExportDialog(records, campaign, opener) {
  const dated = records.map((entry) => {
    const timestamp = new Date(entry.at);
    return { entry, day: Number.isFinite(timestamp.getTime()) ? timestamp.toISOString().slice(0, 10) : "" };
  }).filter(({ day }) => day);
  const dates = dated.map(({ day }) => day).sort();
  const from = node("input", "");
  const to = node("input", "");
  from.type = to.type = "date";
  from.value = dates[0] ?? "";
  to.value = dates.at(-1) ?? "";
  from.autofocus = true;
  const message = paragraph(dates.length ? "" : "No completion history is available to export.", "history-export-message");
  message.setAttribute("role", "status");
  const title = node("h2", "", "Export completion history");
  title.id = "history-export-title";
  const close = control("×", () => dialog.close());
  close.setAttribute("aria-label", "Close export dialog");
  const submit = node("button", "primary", "Export CSV");
  submit.type = "submit";
  submit.disabled = !dates.length;
  const form = node("form", "history-export-form",
    node("div", "section-head", title, close),
    paragraph("Select the date range to export. All dates use UTC."),
    node("div", "history-export-dates", node("label", "", "From", from), node("label", "", "To", to)),
    message, node("div", "header-actions", control("Cancel", () => dialog.close()), submit));
  form.noValidate = true;
  const dialog = node("dialog", "history-export-dialog", form);
  dialog.setAttribute("aria-labelledby", title.id);
  dialog.addEventListener("close", () => opener.focus({ preventScroll: true }));
  let pressedBackdrop = false;
  dialog.addEventListener("pointerdown", (event) => { pressedBackdrop = event.target === dialog; });
  dialog.addEventListener("click", (event) => {
    if (pressedBackdrop && event.target === dialog) dialog.close();
    pressedBackdrop = false;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const start = from.value;
    const end = to.value;
    if (!start || !end || !from.validity.valid || !to.validity.valid ||
        !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      message.textContent = "Enter valid From and To dates.";
      return;
    }
    if (start > end) {
      message.textContent = "From must be on or before To.";
      return;
    }
    const matches = dated.filter(({ day }) => day >= start && day <= end);
    if (!matches.length) {
      message.textContent = "No completion records match this range.";
      return;
    }
    const rows = [["Campaign", "Milestone", "Action", "Timestamp (UTC)", "Acting persona", "Approval feedback"],
      ...matches.map(({ entry }) => [
        campaign, entry.name, historyAction(entry), entry.at, entry.actor ?? "", entry.feedback ?? "",
      ])];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const download = node("a", "");
    download.href = url;
    download.download = "fieldframe-completion-history_" + start + "_to_" + end + ".csv";
    form.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    dialog.close();
  });
  return dialog;
}

function historyAction(entry, includeReason = true) {
  const labels = {
    complete: "Completed", reopen: "Reopened", submit: "Submitted for approval",
    resubmit: "Resubmitted for approval", approve: "Approved and completed", reject: "Rejected",
  };
  return (labels[entry.action] || entry.action) + (includeReason && entry.reason ? ": " + entry.reason : "");
}

let milestonePopup = null;

function closeMilestonePopup(restoreFocus = false) {
  if (!milestonePopup) return;
  const { popup, anchor, listeners } = milestonePopup;
  milestonePopup = null;
  listeners.abort();
  popup.remove();
  anchor.setAttribute("aria-expanded", "false");
  if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
}

function openMilestonePopup(task, anchor) {
  if (milestonePopup?.anchor === anchor) return closeMilestonePopup(true);
  closeMilestonePopup();
  const title = node("h2", "", task.name);
  title.id = "milestone-popup-title";
  const close = control("×", () => closeMilestonePopup(true));
  close.setAttribute("aria-label", "Close milestone details");
  const popup = node("section", "card milestone-popup",
    node("div", "section-head", title, close), paragraph(task.role, "support"),
    paragraph("Due " + fullDate(task.due)), paragraph(displayApprovalStatus(task.status), milestoneTone(task)));
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-labelledby", title.id);
  if (task.days_overdue && task.status !== "Overdue") popup.append(paragraph("Overdue", "warning"));
  if (task.status === "Changes required") popup.append(paragraph(task.feedback, "warning"));
  const complete = task.status === "Completed";
  const latest = state.submissions.findLast((item) => item.task_id === task.id);
  if (latest) {
    const label = complete ? "Approved evidence and history" :
      isAdmin() && task.status === "Pending approval" ? "Review submission" : "Inspect evidence";
    const review = link(label, "Approvals");
    review.addEventListener("click", () => {
      selectedReview = latest.id;
      approvalQueue = "Production";
      closeMilestonePopup();
    });
    popup.append(review);
  }
  if (complete && isAdmin()) {
    popup.append(control("Reopen", () => {
      closeMilestonePopup(true);
      run("reopen", { task_id: task.id, revision: task.revision });
    }));
  } else if (!complete && task.status !== "Pending approval") {
    if (isAdmin()) {
      popup.append(paragraph(task.status === "Changes required" ?
        "Awaiting revised team submission" : "Awaiting team submission", "support"));
    } else {
      popup.append(control(task.status === "Changes required" ? "Resubmit for approval" : "Complete", () => {
        closeMilestonePopup(true);
        evidenceDialog(task, anchor);
      }));
    }
  }

  document.body.append(popup);
  const bounds = anchor.getBoundingClientRect();
  const { width, height } = popup.getBoundingClientRect();
  const right = document.documentElement.clientWidth;
  const visible = overlayViewport?.scale === 1 ? overlayViewport : null;
  const top = visible?.offsetTop ?? 0;
  const bottom = top + (visible?.height ?? document.documentElement.clientHeight);
  const beside = bounds.right + width + 16 <= right ? bounds.right + 8 : bounds.left - width - 8;
  popup.style.left = Math.max(8, Math.min(beside < 8 ? bounds.left : beside, right - width - 8)) + "px";
  popup.style.top = Math.max(top + 8, Math.min(beside < 8 ? bounds.bottom + 8 : bounds.top, bottom - height - 8)) + "px";

  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  milestonePopup = { popup, anchor, listeners };
  anchor.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", (event) => {
    if (!popup.contains(event.target) && !anchor.contains(event.target)) closeMilestonePopup();
  }, options);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMilestonePopup(true);
    }
  }, options);
  window.addEventListener("resize", () => closeMilestonePopup(true), options);
  overlayViewport?.addEventListener("resize", () => closeMilestonePopup(true), options);
  window.addEventListener("scroll", (event) => {
    if (!popup.contains(event.target)) closeMilestonePopup(true);
  }, { ...options, capture: true });
  close.focus({ preventScroll: true });
}

const evidenceGuidance = {
  artwork: "Campaign artwork image or artwork document.",
  proofs: "Print proof or mockup.",
  approved: "Client approval document or confirmation evidence.",
  printing: "Production photograph or print confirmation.",
  install: "Installation photographs.",
  photos: "Campaign photography.",
  recap: "Campaign recap document.",
  invoiced: "Invoice document or supporting invoice reference document.",
};

function approvalDialog(title, opener) {
  const heading = node("h2", "", title);
  heading.id = "approval-dialog-title";
  const form = node("form", "approval-form", heading);
  const message = paragraph("", "warning");
  message.setAttribute("role", "status");
  const dialog = node("dialog", "approval-dialog", form);
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (opener.isConnected) opener.focus({ preventScroll: true });
    else if (opener.dataset.calendarKey) focusCalendarControl(opener.dataset.calendarKey);
    else $("page-title").focus();
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  document.body.append(dialog);
  return { dialog, form, message };
}

function fileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",", 2)[1]);
    reader.onerror = () => reject(new Error("Unable to read the selected file."));
    reader.readAsDataURL(file);
  });
}

async function validEvidenceHeader(file) {
  const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const text = String.fromCharCode(...header);
  const name = file.name.toLowerCase();
  if (name.endsWith(".png")) return text.startsWith("\x89PNG\r\n\x1a\n") && text.slice(12) === "IHDR";
  if (name.endsWith(".webp")) return text.startsWith("RIFF") && text.slice(8, 12) === "WEBP";
  if (name.endsWith(".pdf")) return /^%PDF-[12]\.[0-9][\r\n]/.test(text);
  return header[0] === 255 && header[1] === 216 && header[2] === 255;
}

function evidenceDialog(task, opener, onSubmitted) {
  const context = state.persona.context;
  const { dialog, form, message } = approvalDialog("Submit milestone evidence", opener);
  const picker = node("input", "");
  picker.type = "file";
  picker.multiple = true;
  picker.accept = ".jpg,.jpeg,.png,.webp,.pdf";
  const notes = node("textarea", "");
  notes.maxLength = 4000;
  const attachments = node("div", "evidence-list");
  const submit = node("button", "primary", "Submit for approval");
  submit.type = "submit";
  submit.disabled = true;
  const cancel = control("Cancel", () => dialog.close());
  let files = [];
  let previews = [];
  let saving = false;

  function refresh() {
    previews.forEach((url) => URL.revokeObjectURL(url));
    previews = [];
    attachments.replaceChildren(...files.map((file, index) => {
      const row = node("div", "evidence-file", node("strong", "", file.name),
        paragraph(Math.ceil(file.size / 1024) + " KiB", "support"),
        control("Remove", () => {
          if (!saving) { files.splice(index, 1); refresh(); picker.focus(); }
        }));
      if (!/\.pdf$/i.test(file.name)) {
        const url = URL.createObjectURL(file);
        previews.push(url);
        const image = node("img", "evidence-image");
        image.src = url;
        image.alt = file.name;
        row.prepend(image);
      } else {
        const download = node("a", "button", "Download selected PDF");
        download.href = url;
        download.download = file.name;
        row.prepend(download);
      }
      return row;
    }));
    submit.disabled = !files.length;
  }

  let selection = 0;
  picker.addEventListener("change", async () => {
    const current = ++selection;
    files = [];
    refresh();
    const selected = [...picker.files];
    picker.value = "";
    if (selected.length > 5 || selected.some((file) => !file.size || file.size > 10 * 1024**2 ||
        !/\.(jpe?g|png|webp|pdf)$/i.test(file.name)) ||
        selected.reduce((total, file) => total + file.size, 0) > 25 * 1024**2) {
      message.textContent = "Choose up to five JPEG, PNG, WebP or PDF files, up to 10 MiB each and 25 MiB total.";
      files = [];
    } else {
      message.textContent = "Checking attachment signatures…";
      const valid = await Promise.all(selected.map(validEvidenceHeader)).catch(() => []);
      if (current !== selection || !dialog.open) return;
      if (valid.length === selected.length && valid.every(Boolean)) {
        files = selected;
        message.textContent = "";
      } else {
        message.textContent = "File contents do not match the selected evidence type.";
      }
    }
    refresh();
  });
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => previews.forEach((url) => URL.revokeObjectURL(url)));
  form.append(paragraph(state.campaign.brand + " · " + state.campaign.campaign, "support"),
    node("strong", "", task.name + " · " + task.role), paragraph(evidenceGuidance[task.id]),
    ...(task.status === "Changes required" && task.feedback ?
      [paragraph("Admin feedback: " + task.feedback, "warning")] : []),
    node("label", "", "Supporting evidence (select again to replace)", picker), attachments,
    node("label", "", "Submission notes (optional)", notes), message,
    node("div", "header-actions", cancel, submit));
  form.addEventListener("submit", async () => {
    if (saving || !files.length) return;
    saving = submit.disabled = picker.disabled = cancel.disabled = true;
    message.textContent = "";
    try {
      const encoded = await Promise.all(files.map(async (file) =>
        ({ name: file.name, data: await fileData(file) })));
      if (await run("submit", { task_id: task.id, revision: task.revision,
        notes: notes.value, files: encoded }, (error) => { message.textContent = error; }, context)) {
        if (onSubmitted) {
          dialog.addEventListener("close", () => $("approval-review-title")?.focus(), { once: true });
          onSubmitted();
        }
        dialog.close();
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      saving = submit.disabled = picker.disabled = cancel.disabled = false;
    }
  });
  dialog.showModal();
}

let selectedReview = null;

function productionApprovals() {
  const records = [...state.submissions].reverse();
  if (isAdmin()) records.sort((a, b) => Number(b.status === "Pending approval") -
    Number(a.status === "Pending approval"));
  const intro = paragraph("Local demo · " + (isAdmin() ? "Admin review queue." : "Team member read-only submission history."), "support");
  if (!records.length) return card("Milestone approvals", intro,
    paragraph(isAdmin() ? "No evidence submitted. Awaiting team submissions." :
      "No evidence submitted. Open a milestone in Production to submit work for approval.", "empty"));
  const requests = node("ul", "rows", ...records.map((record) => {
    const task = state.tasks.find((item) => item.id === record.task_id);
    const button = control((isAdmin() ? "Review v" : "Inspect v") + record.version, () => {
      selectedReview = record.id;
      render();
      $("approval-review-title").focus();
    });
    button.setAttribute("aria-label", (isAdmin() ? "Review " : "Inspect ") + task.name + " submission " + record.version);
    return node("li", "", node("div", "", node("strong", "", task.name + " · " + displayApprovalStatus(record.status)),
      paragraph(record.campaign + " · " + task.role, "support"),
      exactTime(record.submitted_at)), button);
  }));
  const record = records.find((item) => item.id === selectedReview);
  return node("div", "stack", card("Milestone approvals", intro, requests),
    ...(record ? [reviewPanel(record)] : []));
}

function reviewPanel(record) {
  const task = state.tasks.find((item) => item.id === record.task_id);
  const heading = node("h2", "", task.name + " · Submission " + record.version);
  heading.id = "approval-review-title";
  heading.tabIndex = -1;
  const files = record.attachments.map((attachment) => {
    const url = "/api/evidence/" + record.id + "/" + attachment.id;
    const download = node("a", "button", "Download " + attachment.name);
    download.href = url;
    download.download = attachment.name;
    const item = node("div", "evidence-file", download,
      paragraph(Math.ceil(attachment.size / 1024) + " KiB", "support"));
    if (attachment.mime.startsWith("image/")) {
      const image = node("img", "evidence-image");
      image.src = url;
      image.alt = attachment.name;
      image.loading = "lazy";
      item.prepend(image);
    }
    return item;
  });
  const previous = state.submissions.filter((item) =>
    item.task_id === task.id && item.version < record.version && item.reason);
  const panel = node("section", "card stack", heading,
    paragraph(task.role + " · " + displayApprovalStatus(record.status), "support"), exactTime(record.submitted_at),
    node("div", "evidence-list", ...files),
    paragraph(record.notes || "No submission notes."),
    ...previous.map((item) => paragraph("Version " + item.version + " feedback: " + item.reason, "warning")));
  if (record.decided_at) panel.append(exactTime(record.decided_at));
  if (record.feedback) panel.append(paragraph("Approval feedback: " + record.feedback));
  if (record.reason) panel.append(paragraph("Rejection reason: " + record.reason, "warning"));
  if (!isAdmin() && task.status === "Changes required" && record.status === "Changes required" &&
      state.submissions.findLast((item) => item.task_id === task.id)?.id === record.id) {
    const resubmit = control("Resubmit evidence", () => evidenceDialog(task, resubmit, () => {
      selectedReview = state.submissions.findLast((item) => item.task_id === task.id)?.id;
      render();
    }), "primary");
    panel.append(node("div", "header-actions", resubmit));
  }
  if (isAdmin() && record.status === "Pending approval") {
    const payload = { task_id: task.id, revision: task.revision, submission_id: record.id };
    const approve = control("Approve", () => approvalFeedbackDialog(task, record, payload, approve), "primary");
    const reject = control("Request changes", () => rejectionDialog(task, payload, reject));
    panel.append(node("div", "header-actions", approve, reject));
  }
  return panel;
}

function approvalFeedbackDialog(task, record, payload, opener) {
  const context = state.persona.context;
  const { dialog, form, message } = approvalDialog("Approve submission", opener);
  const feedback = node("textarea", "");
  feedback.maxLength = 4000;
  feedback.autofocus = true;
  const confirm = node("button", "primary", "Confirm approval");
  confirm.type = "submit";
  const cancel = control("Cancel", () => dialog.close());

  form.append(paragraph(task.name + " · " + record.campaign),
    paragraph("Submission version " + record.version, "support"),
    node("label", "", "Approval feedback (optional)", feedback), message,
    node("div", "header-actions", cancel, confirm));
  form.addEventListener("submit", async () => {
    if (confirm.disabled) return;
    confirm.disabled = cancel.disabled = true;
    message.textContent = "";
    try {
      if (await run("approve", { ...payload, feedback: feedback.value },
        (error) => { message.textContent = error; }, context)) {
        dialog.addEventListener("close", () => $("approval-review-title")?.focus(), { once: true });
        dialog.close();
      }
    } finally {
      confirm.disabled = cancel.disabled = false;
    }
  });
  dialog.addEventListener("cancel", (event) => { if (cancel.disabled) event.preventDefault(); });
  dialog.showModal();
}

function rejectionDialog(task, payload, opener) {
  const context = state.persona.context;
  const { dialog, form, message } = approvalDialog("Request changes · " + task.name, opener);
  const reason = node("textarea", "");
  reason.maxLength = 4000;
  reason.required = true;
  const confirm = node("button", "primary", "Confirm rejection");
  confirm.type = "submit";
  confirm.disabled = true;
  const cancel = control("Cancel", () => dialog.close());
  reason.addEventListener("input", () => { confirm.disabled = !reason.value.trim(); });
  form.append(paragraph("Identify what needs changing before the work can be approved."),
    node("label", "", "Rejection reason", reason), message,
    node("div", "header-actions", cancel, confirm));
  form.addEventListener("submit", async () => {
    if (!reason.value.trim() || confirm.disabled) return;
    confirm.disabled = cancel.disabled = true;
    if (await run("reject", { ...payload, reason: reason.value },
      (error) => { message.textContent = error; }, context)) dialog.close();
    confirm.disabled = cancel.disabled = false;
  });
  dialog.addEventListener("cancel", (event) => { if (cancel.disabled) event.preventDefault(); });
  dialog.showModal();
}


function isAdmin() {
  return state?.persona.name === "Admin";
}

function displayApprovalStatus(status) {
  return status === "Pending approval" && !isAdmin() ? "Pending admin approval" : status;
}

const personaSelect = $("persona");
personaSelect.addEventListener("change", async () => {
  if (busy) {
    personaSelect.value = state.persona.name;
    return;
  }
  busy = true;
  personaSelect.disabled = true;
  try {
    const result = await request("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Demo-Persona-Context": state.persona.context },
      body: JSON.stringify({ action: "switch-persona", name: personaSelect.value }),
    });
    state.persona = result.persona;
    state.notifications = result.notifications;
    render();
    notify("Acting as " + state.persona.name + " in demo mode.");
  } catch (error) {
    personaSelect.value = state.persona.name;
    notify(error.message, true);
  } finally {
    personaSelect.disabled = false;
    personaSelect.focus({ preventScroll: true });
    busy = false;
  }
});


const leadStatuses = ["Qualified", "Needs review", "Not qualified", "Declined", "Opted out"];
const leadTone = { Qualified: "positive", "Needs review": "warning",
  "Not qualified": "support", Declined: "support", "Opted out": "warning" };
let selectedLead = null;
let leadQuery = "";
let leadFilter = "All";

function leadStatus(status) {
  return node("span", "lead-status " + leadTone[status], status);
}

function leadDistribution(prospects, counts) {
  const total = prospects.length;
  const chart = svg("svg", { class: "lead-donut", viewBox: "5 5 154 154", role: "group",
    "aria-label": "Qualification distribution for " + total + " prospects" });
  chart.append(svg("circle", { cx: 82, cy: 82, r: 61, class: "lead-donut-track" }));
  const inspection = paragraph(total ? "Focus or hover over a category for its share." :
    "Import fictional prospects to see the distribution.", "support lead-chart-inspection");
  inspection.setAttribute("role", "status");

  let offset = 0;
  const legendItems = leadStatuses.map((status, index) => {
    const count = counts[status];
    const share = total ? count * 100 / total : 0;
    const color = "lead-category-" + index;
    const percentage = percentFormat.format(share) + "%";
    const description = status + ": " + count + " of " + total + " prospects (" + percentage + ")";
    const inspect = () => { inspection.textContent = description; };
    if (count) {
      const segment = svg("circle", {
        cx: 82, cy: 82, r: 61, pathLength: 100, class: "lead-donut-segment " + color,
        "stroke-dasharray": share + " " + (100 - share), "stroke-dashoffset": -offset,
        transform: "rotate(-90 82 82)", tabindex: 0, role: "img", "aria-label": description,
      });
      segment.append(svg("title", {}, description));
      segment.addEventListener("pointerenter", inspect);
      segment.addEventListener("focus", inspect);
      chart.append(segment);
      offset += share;
    }
    const key = control("", inspect, "lead-legend-key");
    key.append(node("span", "lead-legend-swatch " + color), status,
      node("strong", "", String(count)), node("span", "lead-legend-share", percentage));
    key.setAttribute("aria-label", description);
    key.addEventListener("focus", inspect);
    key.addEventListener("pointerenter", inspect);
    return node("li", "", key);
  });

  const donut = node("div", "lead-donut-frame", chart,
    node("div", "lead-donut-center", paragraph(String(total), "lead-donut-total"),
      paragraph("Prospects", "lead-donut-label")));
  const section = card("Qualification distribution",
    paragraph("Local rules use industry, market, role, campaign fit and reply intent.", "support"),
    donut, node("ul", "lead-distribution", ...legendItems), inspection);
  section.classList.add("lead-qualification");
  return section;
}

function prospectTable(prospects) {
  const label = node("caption", "lead-caption", "Fictional prospect records");
  label.id = "lead-prospect-caption";
  const header = node("tr", "", ...["Company / contact", "Industry / market", "Qualification", "CRM"]
    .map((text) => node("th", "", text)));
  header.setAttribute("role", "row");
  for (const cell of header.children) {
    cell.scope = "col";
    cell.setAttribute("role", "columnheader");
  }
  const head = node("thead", "", header);
  const body = node("tbody", "");
  head.setAttribute("role", "rowgroup");
  body.setAttribute("role", "rowgroup");
  const table = node("table", "lead-table", label, head, body);
  table.setAttribute("role", "table");
  table.setAttribute("aria-labelledby", label.id);
  const records = node("div", "lead-table-scroll", table);

  const search = node("input", "");
  search.type = "search";
  search.value = leadQuery;
  search.placeholder = "Company, contact or market";
  const status = node("select", "", ...["All", ...leadStatuses].map((item) => {
    const option = node("option", "", item);
    option.value = item;
    return option;
  }));
  status.value = leadFilter;
  const matches = paragraph("", "support lead-results");
  matches.setAttribute("role", "status");

  function showRows() {
    const query = leadQuery.trim().toLowerCase();
    const visible = prospects.filter((lead) => (leadFilter === "All" || lead.status === leadFilter) &&
      [lead.company, lead.contact, lead.market, lead.industry, lead.email, lead.role]
        .some((value) => value.toLowerCase().includes(query)));
    matches.textContent = "Showing " + visible.length + " of " + prospects.length + " prospects";
    body.replaceChildren(...visible.map((lead) => {
      const selectProspect = () => {
        selectedLead = lead.id;
        render();
        $("lead-detail-title").focus();
      };
      const button = control(lead.company, selectProspect, "lead-company");
      button.setAttribute("aria-pressed", String(selectedLead === lead.id));
      const row = node("tr", selectedLead === lead.id ? "lead-selectable lead-row-selected" : "lead-selectable",
        node("td", "lead-record-identity", button, paragraph(lead.contact + " · " + lead.role, "support")),
        node("td", "lead-record-market", node("span", "lead-table-value", lead.industry), paragraph(lead.market, "support")),
        node("td", "lead-record-status", leadStatus(lead.status)),
        node("td", "lead-record-crm lead-table-value", node("span", "lead-record-label support", "CRM"), lead.crm_status));
      row.setAttribute("role", "row");
      for (const cell of row.cells) cell.setAttribute("role", "cell");
      row.addEventListener("click", (event) => {
        if (!event.target.closest("button, a, input, select, textarea, label, [role=button], [contenteditable]")) {
          selectProspect();
        }
      });
      return row;
    }));
    if (!visible.length) {
      const cell = node("td", "", prospects.length ? "No prospects match these filters." :
        "Import the fictional Apollo list to begin.");
      cell.colSpan = 4;
      cell.setAttribute("role", "cell");
      const emptyRow = node("tr", "lead-record-empty", cell);
      emptyRow.setAttribute("role", "row");
      body.append(emptyRow);
    }
  }

  search.addEventListener("input", () => { leadQuery = search.value; showRows(); });
  status.addEventListener("change", () => { leadFilter = status.value; showRows(); });
  showRows();
  const section = card("Prospects",
    node("div", "lead-filters", node("label", "", "Search prospects", search),
      node("label", "", "Qualification", status)), matches, records);
  section.classList.add("lead-prospects");
  return section;
}

async function runLeadDetail(action, payload) {
  if (await run(action, payload)) $("lead-detail-title")?.focus();
}

function qualificationChecklist(reasons) {
  return node("ul", "lead-reasons", ...reasons.map((reason) => {
    // Use explicit wording from the result. Unrecognized reasons get a neutral mark.
    let tone = "neutral";
    let path = "M4 8h8";
    if (/^(Industry|Market|Campaign relevance) matches:|^Contact has a target decision-making role\.$|^Explicit interest recorded\.$/.test(reason)) {
      tone = "positive";
      path = "M3 8l3 3 7-7";
    } else if (/is outside the target:|Follow-up is suppressed\./.test(reason)) {
      tone = "warning";
      path = "M5 5l6 6m0-6-6 6";
    } else if (/requires confirmation|is unclear|without confirming interest|^No clear/.test(reason)) {
      tone = "warning";
      path = "M8 3.5v5m0 3v.5";
    }
    const marker = svg("svg", { viewBox: "0 0 16 16", class: "lead-reason-mark " + tone,
      "aria-hidden": "true" });
    marker.append(svg("path", { d: path }));
    return node("li", "", marker, node("span", "", reason));
  }));
}

function leadConversationSummary(lead, scenarios) {
  const icon = svg("svg", { viewBox: "0 0 20 20", "aria-hidden": "true" });
  icon.append(svg("path", { d: "M3 4h14v10H8l-5 3V4Zm4 4h6m-6 3h4" }));
  const view = control("", () => openLeadConversation(lead.id, scenarios, view));
  view.id = "view-lead-conversation";
  view.setAttribute("aria-haspopup", "dialog");
  view.append(icon, "View conversation");
  const count = lead.replies.length;
  const last = lead.replies.at(-1);
  return node("section", "lead-conversation-summary lead-profile-section",
    node("div", "", node("h3", "", "Conversation"),
      paragraph(count + (count === 1 ? " reply" : " replies"), "support"),
      ...(last?.at ? [node("div", "support", "Latest reply · ", exactTime(last.at))] : [])),
    view);
}

function openLeadConversation(leadId, scenarios, opener, review = null) {
  const title = node("h2", "", "Conversation");
  title.id = "lead-conversation-title";
  const identity = node("div", "conversation-identity");
  const thread = node("div", "conversation-thread");
  thread.setAttribute("role", "region");
  thread.setAttribute("aria-label", "Conversation and outreach");
  thread.tabIndex = 0;
  const actions = node("div", "conversation-actions");
  const feedback = paragraph("", "support conversation-feedback");
  feedback.setAttribute("role", "status");
  const close = control("Close", dismiss);
  close.autofocus = true;
  const dialog = node("dialog", "conversation-drawer",
    node("header", "conversation-header", node("div", "section-head", title, close), identity),
    thread, node("footer", "conversation-footer", actions, feedback));
  dialog.setAttribute("aria-labelledby", title.id);

  const scrollTop = window.scrollY;
  const route = location.hash;
  let closing = false;
  let sending = false;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function scrollConversation(target) {
    const scroller = getComputedStyle(thread).overflowY === "visible" ? dialog : thread;
    const targetRect = (target || thread).getBoundingClientRect();
    const scrollRect = scroller.getBoundingClientRect();
    const offset = target ? targetRect.top - scrollRect.top : targetRect.bottom - scrollRect.bottom;
    scroller.scrollTop += offset;
    if (!target && scroller === thread) thread.scrollTop = thread.scrollHeight;
  }

  async function dismiss() {
    if (closing) return;
    closing = true;
    if (!motion.matches) {
      await dialog.animate([{ transform: "translateX(0)" }, { transform: "translateX(100%)" }],
        { duration: 150, easing: "ease-in", fill: "forwards" }).finished.catch(() => {});
    }
    dialog.close();
  }

  async function performOutreach(action, payload, reportError, context) {
    if (busy || sending || closing) return false;
    sending = true;
    feedback.textContent = "";
    feedback.classList.remove("warning");
    try {
      const success = await run(action, payload, reportError || ((error) => {
        feedback.textContent = error;
        feedback.classList.add("warning");
      }), context, (message) => { feedback.textContent = message; });
      if (success && dialog.open && !closing) {
        showThread();
        if (action === "outreach-send") {
          const latest = thread.querySelector(".conversation-messages li:last-child");
          if (latest) scrollConversation(latest);
        } else {
          scrollConversation();
        }
        thread.focus({ preventScroll: true });
      }
      return success;
    } finally {
      sending = false;
    }
  }

  function showThread(scrollToLatest = false) {
    const lead = state.leads.prospects.find((item) => item.id === leadId);
    if (!lead) {
      identity.replaceChildren();
      actions.replaceChildren();
      thread.replaceChildren(paragraph("This prospect is no longer available.", "empty"));
      return;
    }
    identity.replaceChildren(node("div", "", node("strong", "conversation-company", lead.company),
      paragraph(lead.contact, "support")), leadStatus(lead.status));
    const draft = state.outreach.drafts.find((item) => item.lead_id === leadId);
    const editor = thread.querySelector("[data-outreach-revision]");
    const version = review && draft?.id === review.draft_id ?
      draft.versions.find((item) => item.version === review.version) : null;
    const composer = version ? outreachDrawerReview(draft, version, performOutreach, () => {
      review = null;
      showThread(true);
      thread.focus({ preventScroll: true });
    }) : outreachComposer(lead, draft, performOutreach, editor);
    thread.replaceChildren(outreachThread(lead, draft?.delivery), composer);

    const choices = scenarios.filter((scenario) => lead.status !== "Opted out" &&
      (lead.status !== "Declined" || scenario.id === "unsubscribe") &&
      (scenario.id !== "interested" || lead.market === "Los Angeles") &&
      scenario.id !== lead.replies.at(-1)?.scenario);
    if (!choices.length) {
      actions.replaceChildren(paragraph("No reply scenarios available for this prospect.", "support"));
    } else {
      const picker = node("select", "", ...choices.map(({ id, label }) => {
        const option = node("option", "", label);
        option.value = id;
        return option;
      }));
      const apply = control("Apply simulated reply", async () => {
        if (busy || sending || closing) return;
        sending = apply.disabled = picker.disabled = true;
        feedback.textContent = "";
        feedback.classList.remove("warning");
        try {
          if (await run("lead-reply", { lead_id: leadId, scenario: picker.value }, (error) => {
            feedback.textContent = error;
            feedback.classList.add("warning");
          }, undefined, (message) => { feedback.textContent = message; }) && dialog.open && !closing) {
            showThread(true);
            thread.focus({ preventScroll: true });
          }
        } finally {
          sending = apply.disabled = picker.disabled = false;
          if (dialog.open && !closing && apply.isConnected) apply.focus({ preventScroll: true });
        }
      }, "primary conversation-reply-action");
      actions.replaceChildren(node("label", "", "Simulate an incoming reply", picker), apply);
    }
    if (scrollToLatest) scrollConversation();
  }

  dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
  dialog.addEventListener("wheel", (event) => {
    if (outsideDrawer(event)) event.preventDefault();
  }, { passive: false });
  function outsideDrawer(event) {
    if (event.target !== dialog) return false;
    const bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX >= bounds.right ||
      event.clientY < bounds.top || event.clientY >= bounds.bottom;
  }
  let backdropPress = false;
  dialog.addEventListener("pointerdown", (event) => { backdropPress = outsideDrawer(event); });
  dialog.addEventListener("click", (event) => {
    if (backdropPress && outsideDrawer(event)) dismiss();
    backdropPress = false;
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (location.hash !== route) return;
    const target = opener.isConnected ? opener : $("view-lead-conversation");
    (target || $("page-title")).focus({ preventScroll: true });
    window.scrollTo({ top: scrollTop, behavior: "instant" });
  });
  showThread();
  document.body.append(dialog);
  dialog.showModal();
  if (review) scrollConversation();
}

function prospectDetails(lead, scenarios) {
  if (!lead) return card("Prospect details", paragraph("Select a company to inspect its qualification, replies and CRM status.", "empty"));
  const heading = node("h2", "", lead.company);
  heading.id = "lead-detail-title";
  heading.tabIndex = -1;
  const identity = node("header", "lead-profile-header",
    node("div", "lead-identity", heading, paragraph(lead.contact, "lead-contact"),
      paragraph(lead.role, "support"), paragraph(lead.email, "support")),
    leadStatus(lead.status));
  const facts = statList([["Industry", lead.industry], ["Market", lead.market],
    ["Source", lead.source], ["Campaign relevance", lead.campaign_fit]], "lead-facts");
  const qualification = node("section", "lead-profile-section",
    node("h3", "", "Qualification reasons"), qualificationChecklist(lead.reasons));

  const conversation = leadConversationSummary(lead, scenarios);

  const eligible = lead.status === "Qualified";
  const crmDetails = statList([
    ["Status", lead.crm_status],
    ...(lead.crm_id ? [["CRM reference", lead.crm_id]] : []),
    ...(lead.crm_at ? [["Last synchronization", exactTime(lead.crm_at)]] : []),
  ], "lead-facts lead-crm-facts");
  const crm = node("section", "lead-profile-section lead-crm",
    node("h3", "", "Local Pipedrive simulation"), crmDetails,
    node("div", "lead-crm-footer",
      paragraph(eligible ? "Eligible for local Pipedrive synchronization." :
        "Local CRM qualification is unavailable for this status.", "support"),
      ...(eligible ? [control("Sync to local CRM",
        () => runLeadDetail("lead-sync", { lead_id: lead.id }), "primary")] : [])));

  return node("section", "card lead-detail", identity, facts,
    qualification, conversation, crm);
}

function leadsWorkspace() {
  const { prospects, activity, scenarios } = state.leads;
  const selected = prospects.find((lead) => lead.id === selectedLead) ?? prospects[0];
  selectedLead = selected?.id ?? null;
  const counts = Object.fromEntries(leadStatuses.map((status) =>
    [status, prospects.filter((lead) => lead.status === status).length]));
  const synced = prospects.filter((lead) => lead.crm_status === "Synchronized").length;
  const overview = node("div", "lead-kpis", ...[
    ["Total prospects", prospects.length], ["Qualified leads", counts.Qualified],
    ["Review required", counts["Needs review"]], ["CRM synchronized", synced],
  ].map(([label, value]) => card(label, paragraph(String(value), "metric"))));
  const actions = node("div", "section-head lead-actions",
    paragraph("Fictional prospects · Simulated Apollo, replies and Pipedrive", "support"),
    control("Simulate Apollo import", () => run("lead-import"), "primary"));
  const recent = card("Lead activity", historyRows(activity.slice(-8), (entry) =>
    node("li", "", paragraph(entry.message), exactTime(entry.at))));
  return node("div", "stack leads-workspace", actions, overview,
    node("div", "lead-workspace-grid", leadDistribution(prospects, counts),
      prospectDetails(selected, scenarios)), prospectTable(prospects), recent);
}


function outreachThread(lead, delivery) {
  const messages = lead.replies.map((reply) => ({ ...reply, incoming: true }));
  if (delivery) messages.push(delivery);
  messages.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  if (!messages.length) return paragraph("No correspondence for this prospect yet.", "empty");
  return node("ol", "conversation-messages", ...messages.map((entry) => node("li",
    entry.incoming ? "" : "outreach-outgoing",
    node("div", "conversation-message-meta",
      node("strong", "conversation-sender", entry.incoming ? lead.contact : entry.actor),
      ...(entry.at ? [exactTime(entry.at)] : [])),
    ...(entry.incoming ? [] : [node("strong", "", entry.subject),
      paragraph("To " + entry.recipient + " · Approved v" + entry.version, "support")]),
    paragraph(entry.incoming ? entry.text : entry.message, "conversation-message-text"),
    paragraph(entry.incoming ? (entry.at ? "Simulated incoming reply" : "Fictional baseline reply") :
      "Outgoing · Sent (simulated)", "support"))));
}

function outreachPayload(draft) {
  return { lead_id: draft.lead_id, draft_id: draft.id, revision: draft.revision };
}

function outreachComposer(lead, draft, perform, previousEditor) {
  const section = node("section", "outreach-composer", node("h3", "", "Outreach draft"));
  if (!draft) {
    section.append(paragraph("Simulated AI-assisted drafting", "support"));
    if (!isAdmin() && lead.status === "Qualified") {
      section.append(control("Generate outreach draft", async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await perform("outreach-generate", { lead_id: lead.id }); }
        finally { button.disabled = false; }
      }, "primary"));
    } else {
      section.append(paragraph(isAdmin() ? "Team members generate outreach drafts." :
        "Only qualified prospects are eligible for outreach.", "support"));
    }
    return section;
  }
  if (isAdmin() && draft.status === "Pending approval") {
    return outreachDrawerReview(draft, draft.versions.at(-1), perform);
  }
  section.append(paragraph(displayApprovalStatus(draft.status) + " · " + draft.recipient, "support"));
  const latest = draft.versions.at(-1);
  const decision = draft.decisions.at(-1);
  if (decision?.version === latest?.version && (decision?.reason || decision?.feedback)) {
    section.append(paragraph(decision.reason || decision.feedback,
      decision.reason ? "warning outreach-copy" : "outreach-copy"));
  }
  if (draft.status === "Sent (simulated)") return section;

  const payload = outreachPayload(draft);
  if (!isAdmin() && lead.status === "Qualified" && ["Draft", "Changes required"].includes(draft.status)) {
    const subject = node("input", "");
    subject.name = "subject";
    subject.maxLength = 240;
    subject.required = true;
    const message = node("textarea", "");
    message.name = "message";
    message.maxLength = 12000;
    message.required = true;
    const retain = previousEditor?.dataset.outreachRevision === draft.revision;
    subject.value = retain ? previousEditor.elements.subject.value : draft.subject;
    message.value = retain ? previousEditor.elements.message.value : draft.message;
    const save = control("Save draft", () => submitDraft("outreach-save"));
    const submit = node("button", "primary", draft.status === "Changes required" ?
      "Resubmit for approval" : "Submit for approval");
    submit.type = "submit";
    const form = node("form", "outreach-editor", node("label", "", "Subject", subject),
      node("label", "", "Message", message), node("div", "header-actions", save, submit));
    form.dataset.outreachRevision = draft.revision;
    async function submitDraft(action) {
      if (busy || !form.reportValidity()) return;
      const content = { ...payload, subject: subject.value, message: message.value };
      save.disabled = submit.disabled = subject.disabled = message.disabled = true;
      try { await perform(action, content); }
      finally { save.disabled = submit.disabled = subject.disabled = message.disabled = false; }
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitDraft("outreach-submit");
    });
    section.append(form);
  } else {
    section.append(node("strong", "", draft.subject), paragraph(draft.message, "outreach-copy"));
    if (!isAdmin() && draft.status === "Approved" && lead.status === "Qualified") {
      const send = control("Simulate send", () => outreachConfirm("send", draft, latest, send, perform), "primary");
      section.append(send);
    } else if (lead.status !== "Qualified") {
      section.append(paragraph("Outreach is unavailable for this qualification status.", "support"));
    }
  }
  return section;
}

let approvalQueue = "Production";
let selectedOutreachReview = null;

function approvals() {
  const selector = node("div", "header-actions approval-queue-selector");
  selector.setAttribute("role", "group");
  selector.setAttribute("aria-label", "Approval request type");
  for (const name of ["Production", "Outreach", "Campaign documents"]) {
    const button = control(name, () => {
      approvalQueue = name;
      render();
      $("approval-queue-" + name).focus();
    });
    button.id = "approval-queue-" + name;
    button.setAttribute("aria-pressed", String(name === approvalQueue));
    selector.append(button);
  }
  return node("div", "stack", selector,
    approvalQueue === "Production" ? productionApprovals() :
      approvalQueue === "Outreach" ? outreachApprovals() : documentApprovals());
}

function outreachApprovals() {
  const entries = state.outreach.drafts.flatMap((draft) => draft.versions.map((version) => {
    const lead = state.leads.prospects.find((item) => item.id === draft.lead_id);
    const decision = draft.decisions.find((item) => item.version === version.version);
    const status = draft.delivery?.version === version.version ? draft.delivery.status :
      decision?.status ?? "Pending approval";
    return { draft, version, lead, status, decision, key: draft.id + "-" + version.version };
  })).sort((a, b) => Number(b.status === "Pending approval") - Number(a.status === "Pending approval") ||
    b.version.submitted_at.localeCompare(a.version.submitted_at));

  const list = entries.length ? node("ul", "rows", ...entries.map((entry) =>
    node("li", "", node("div", "", node("strong", "", entry.version.subject),
      paragraph((entry.lead?.company ?? entry.version.recipient) + " · v" + entry.version.version +
        " · " + displayApprovalStatus(entry.status), "support"), exactTime(entry.version.submitted_at)),
    control("View submission", () => {
      selectedOutreachReview = entry.key;
      render();
      $("outreach-review-title").focus();
    })))) : paragraph("No outreach drafts have been submitted for review.", "empty");
  const selected = entries.find((entry) => entry.key === selectedOutreachReview);
  const queue = card("Outreach approvals", paragraph(isAdmin() ?
    "Local demo review queue for outreach drafts." : "Read-only outreach submissions and Admin decisions.", "support"), list);
  if (!selected) return queue;

  const { draft, version, lead, status } = selected;
  const title = node("h2", "", version.subject);
  title.id = "outreach-review-title";
  title.tabIndex = -1;
  const details = node("section", "card stack outreach-review", title,
    paragraph((lead ? lead.company + " · " + lead.contact + " · " : "") +
      "v" + version.version + " · " + displayApprovalStatus(status), "support"),
    paragraph("To " + version.recipient, "support"), exactTime(version.submitted_at),
    paragraph(version.message, "outreach-copy"),
    node("h3", "", "Decision history"),
    historyRows(draft.decisions.filter((decision) => decision.version <= version.version), (decision) =>
      node("li", "", node("div", "", node("strong", "", "v" + decision.version + " · " + decision.status),
        paragraph([decision.actor, decision.feedback || decision.reason].filter(Boolean).join(" · "), "outreach-copy")),
      exactTime(decision.at))));
  details.append(...outreachReviewActions(draft, version, run));
  return node("div", "stack", queue, details);
}

function outreachConfirm(kind, draft, version, opener, perform) {
  const context = state.persona.context;
  const labels = {
    approve: ["Approve outreach", "Confirm approval"],
    reject: ["Request outreach changes", "Confirm changes request"],
    send: ["Simulate Gmail send", "Confirm simulated send"],
  };
  const [title, confirmation] = labels[kind];
  const { dialog, form, message } = approvalDialog(title, opener);
  const cancel = control("Cancel", () => dialog.close());
  const submit = node("button", "primary", confirmation);
  submit.type = "submit";
  form.append(paragraph(version.subject, "outreach-copy"),
    paragraph("To " + version.recipient + " · v" + version.version, "support"));

  const comment = node("textarea", "");
  if (kind === "send") {
    form.append(paragraph("Record a local Gmail simulation for this approved version. It will appear as a simulated outgoing message."));
  } else {
    comment.maxLength = 4000;
    comment.required = kind === "reject";
    form.append(node("label", "", kind === "reject" ? "Reason for changes" : "Approval feedback (optional)", comment));
  }
  form.append(message, node("div", "header-actions", cancel, submit));
  form.addEventListener("submit", async () => {
    if (submit.disabled || busy) return;
    if (kind === "reject" && !comment.value.trim()) {
      message.textContent = "Enter a reason for the requested changes.";
      comment.focus();
      return;
    }
    const details = { ...outreachPayload(draft), version: version.version,
      ...(kind === "send" ? { confirmed: true } :
        kind === "reject" ? { reason: comment.value } : { feedback: comment.value }) };
    submit.disabled = cancel.disabled = true;
    try {
      if (await perform("outreach-" + kind, details, (error) => { message.textContent = error; }, context)) {
        dialog.addEventListener("close", () => {
          const target = document.querySelector(".conversation-drawer[open] .conversation-thread") ||
            $("outreach-review-title");
          target?.focus({ preventScroll: true });
        }, { once: true });
        dialog.close();
      }
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  });
  dialog.addEventListener("cancel", (event) => { if (cancel.disabled) event.preventDefault(); });
  dialog.showModal();
}

function outreachActivity() {
  return card("Outreach activity", paragraph("Simulated outreach workflow events.", "support"),
    historyRows(state.outreach.activity, (entry) => node("li", "",
      node("div", "", paragraph(entry.message), paragraph(entry.actor, "support")), exactTime(entry.at))));
}


function outreachReviewActions(draft, version, perform) {
  if (!isAdmin() || draft.status !== "Pending approval" || draft.versions.at(-1)?.version !== version.version) return [];
  const approve = control("Approve", () => outreachConfirm("approve", draft, version, approve, perform), "primary");
  const reject = control("Request changes", () => outreachConfirm("reject", draft, version, reject, perform));
  return [node("div", "header-actions", approve, reject)];
}

function outreachDrawerReview(draft, version, perform, showCurrent) {
  const decision = draft.decisions.find((entry) => entry.version === version.version);
  const status = draft.delivery?.version === version.version ? draft.delivery.status :
    decision?.status ?? "Pending approval";
  return node("section", "outreach-composer outreach-version",
    node("h3", "", "Outreach submission v" + version.version),
    node("strong", "", version.subject),
    paragraph("To " + version.recipient + " · " + displayApprovalStatus(status), "support"),
    exactTime(version.submitted_at), paragraph(version.message, "outreach-copy"),
    ...(decision ? [node("div", "outreach-decision",
      paragraph(decision.actor + " · " + decision.status, "support"), exactTime(decision.at),
      ...((decision.reason || decision.feedback) ? [paragraph(decision.reason || decision.feedback, "outreach-copy")] : []))] : []),
    ...outreachReviewActions(draft, version, perform),
    ...(showCurrent ? [control("View current outreach", showCurrent)] : []));
}

const notificationBell = control("", openNotifications, "utility-button notification-bell");
notificationBell.setAttribute("aria-label", "Notifications");
notificationBell.title = "Notifications";
notificationBell.disabled = true;
notificationBell.setAttribute("aria-haspopup", "dialog");
notificationBell.setAttribute("aria-expanded", "false");
const bellIcon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
bellIcon.append(svg("path", { d: "M18 8a6 6 0 0 0-12 0c0 7-2 7-2 9h16c0-2-2-2-2-9M10 21h4" }));
const unreadBadge = node("span", "notification-unread-count");
unreadBadge.setAttribute("aria-hidden", "true");
unreadBadge.hidden = true;
notificationBell.append(bellIcon, unreadBadge);
$("workspace-menu").before(notificationBell);

function updateNotificationBell() {
  const count = state.notifications.filter((item) => !item.read).length;
  unreadBadge.textContent = String(count);
  unreadBadge.hidden = count === 0;
  notificationBell.disabled = false;
  const label = "Notifications, " + count + " unread";
  notificationBell.setAttribute("aria-label", label);
  notificationBell.title = label;
}

function openNotifications() {
  const heading = node("h2", "", "Notifications");
  heading.id = "notification-panel-title";
  heading.tabIndex = -1;
  const contents = node("div", "notification-list");
  const feedback = paragraph("", "warning notification-feedback");
  feedback.setAttribute("role", "status");
  const close = control("Close", () => dialog.close());
  close.autofocus = true;
  const markAll = control("Mark all as read", async () => {
    if (await act("outreach-notifications-read-all")) {
      draw();
      heading.focus({ preventScroll: true });
    }
  });
  const dialog = node("dialog", "notification-panel",
    node("header", "", node("div", "section-head", heading, close),
      paragraph(state.persona.name, "support")),
    node("div", "notification-toolbar", markAll), feedback, contents);
  dialog.setAttribute("aria-labelledby", heading.id);
  let destination = null;
  let backdropPress = false;
  let pending = false;

  async function act(action, payload) {
    if (pending || busy) return false;
    pending = true;
    feedback.textContent = "";
    try {
      return await run(action, payload, (error) => { feedback.textContent = error; }, undefined, () => {});
    } finally {
      pending = false;
    }
  }

  function draw() {
    const entries = [...state.notifications].reverse();
    markAll.disabled = !entries.some((entry) => !entry.read);
    contents.replaceChildren(entries.length ? node("ul", "", ...entries.map((entry) => {
      const button = control("", async () => {
        if (await act("outreach-notification-read", { notification_id: entry.id })) {
          if (!dialog.open) return;
          destination = entry;
          dialog.close();
        }
      }, "notification-entry");
      button.append(node("strong", "", entry.title),
        paragraph(entry.company + " · " + (entry.workflow ?
          documentTypes[entry.workflow].title : "Outreach " + entry.draft_id.slice(0, 8)) +
          " · v" + entry.version, "support"),
        paragraph(entry.status + " · " + (entry.read ? "Read" : "Unread"), "support"),
        exactTime(entry.at));
      if (!entry.read) button.classList.add("is-unread");
      return node("li", "", button);
    })) : paragraph("No workflow notifications for this persona yet.", "empty"));
  }

  dialog.addEventListener("pointerdown", (event) => { backdropPress = event.target === dialog; });
  dialog.addEventListener("click", (event) => {
    if (backdropPress && event.target === dialog) dialog.close();
    backdropPress = false;
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    notificationBell.setAttribute("aria-expanded", "false");
    if (!destination) {
      notificationBell.focus({ preventScroll: true });
      return;
    }
    if (destination.workflow) {
      const { workflow: kind, record_id: id, version } = destination;
      documentSelections.set(kind, { id, version });
      if (documentTypes[kind].page === "Recaps") activeRecapsTab = kind;
      const hash = "#" + documentTypes[kind].page.toLowerCase();
      if (location.hash !== hash) history.pushState(null, "", hash);
      render();
      revealDocumentTarget($("document-history-" + kind) || $("document-review-" + kind) || $("page-title"));
      return;
    }
    selectedLead = destination.lead_id;
    if (location.hash !== "#leads") history.pushState(null, "", "#leads");
    render();
    const opener = $("view-lead-conversation");
    if (opener && selectedLead === destination.lead_id) {
      opener.focus();
      openLeadConversation(selectedLead, state.leads.scenarios, opener, destination);
    } else {
      notify("The prospect is no longer available.", true);
      $("page-title").focus();
    }
  });
  draw();
  document.body.append(dialog);
  dialog.showModal();
  notificationBell.setAttribute("aria-expanded", "true");
}


// Move the same navigation and utilities between the wide and compact shell.
const compactShell = window.matchMedia("(max-width: 900px)");
const workspaceNav = $("navigation");
const workspaceDrawer = $("workspace-drawer");
const workspaceMenu = $("workspace-menu");

function alignWorkspaceShell() {
  const toolbar = $("workspace-utilities");
  const active = document.activeElement;
  const restoreFocus = workspaceNav.contains(active) || toolbar.contains(active) || workspaceDrawer.open;
  if (compactShell.matches) {
    workspaceDrawer.append(workspaceNav);
    document.querySelector(".sidebar-brand-row").append(toolbar);
  } else {
    if (workspaceDrawer.open) workspaceDrawer.close("layout");
    document.querySelector(".sidebar .local").before(workspaceNav);
    $("workspace-demo").before(toolbar);
  }
  if (restoreFocus) {
    const target = active?.getClientRects().length ? active :
      (compactShell.matches ? workspaceMenu : workspaceNav.querySelector('[aria-current="page"]'));
    target?.focus({ preventScroll: true });
  }
}

workspaceMenu.addEventListener("click", () => {
  workspaceDrawer.returnValue = "";
  workspaceDrawer.showModal();
  workspaceMenu.setAttribute("aria-expanded", "true");
  workspaceNav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
});
workspaceDrawer.addEventListener("close", () => {
  workspaceMenu.setAttribute("aria-expanded", "false");
  if (compactShell.matches && !["navigation", "layout"].includes(workspaceDrawer.returnValue)) {
    workspaceMenu.focus({ preventScroll: true });
  }
});
workspaceNav.addEventListener("click", (event) => {
  const destination = event.target.closest("a");
  if (!workspaceDrawer.open || !destination || event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  workspaceDrawer.close("navigation");
  if (destination.hash === location.hash) $("page-title").focus();
});

function onDrawerBackdrop(event) {
  if (event.target !== workspaceDrawer) return false;
  const bounds = workspaceDrawer.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX >= bounds.right ||
    event.clientY < bounds.top || event.clientY >= bounds.bottom;
}
let workspaceBackdropPress = false;
workspaceDrawer.addEventListener("pointerdown", (event) => {
  workspaceBackdropPress = onDrawerBackdrop(event);
});
workspaceDrawer.addEventListener("click", (event) => {
  if (workspaceBackdropPress && onDrawerBackdrop(event)) workspaceDrawer.close();
  workspaceBackdropPress = false;
});
compactShell.addEventListener("change", alignWorkspaceShell);

// Use the visible viewport for overlays when a soft keyboard or dynamic chrome reduces it.
const overlayViewport = window.visualViewport;
function fitOverlaysToViewport() {
  const root = document.documentElement;
  const visible = overlayViewport && overlayViewport.scale === 1;
  const height = visible ? overlayViewport.height : window.innerHeight;
  const top = visible ? Math.max(0, overlayViewport.offsetTop) : 0;
  root.style.setProperty("--overlay-height", height + "px");
  root.style.setProperty("--overlay-top", top + "px");
  root.classList.toggle("short-overlay-viewport", height < 500);
}
window.addEventListener("resize", fitOverlaysToViewport);
overlayViewport?.addEventListener("resize", fitOverlaysToViewport);
overlayViewport?.addEventListener("scroll", fitOverlaysToViewport);
fitOverlaysToViewport();
alignWorkspaceShell();

const documentTypes = {
  proposal: { title: "Proposal", page: "Proposals", generate: "Generate proposal", download: true,
    detail: "Deterministic simulated AI drafting. Google Slides and Google Drive remain unconfigured." },
  invoice: { title: "Invoice", page: "Finance", generate: "Prepare invoice", download: true,
    detail: "Server-calculated campaign pricing. QuickBooks remains unconfigured." },
  reminder: { title: "Payment reminder", page: "Finance", generate: "Prepare reminder",
    detail: "Prepare and review a reminder for the local simulated invoice. Gmail remains unconfigured." },
  recap: { title: "Campaign recap", page: "Recaps", generate: "Generate recap", download: true,
    detail: "Based on recorded milestones and approved evidence. Google Drive and Google Slides remain unconfigured." },
  social: { title: "Instagram caption", page: "Recaps", generate: "Prepare caption",
    detail: "Prepare and review a simulated Instagram draft. Buffer remains unconfigured." },
};
const documentSelections = new Map();
const openDocumentPanels = new Map();
let documentPanelRoute = null;
const recapsTabs = ["recap", "social"];
const inlineDocumentHistory = new Set(["proposal", "invoice", ...recapsTabs]);
let activeRecapsTab = "recap";
const documentEdits = new Map();
let selectedDocumentReview = null;
const documentCurrency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const documentFieldLabels = {
  narrative: "Narrative", notes: "Invoice notes (optional)", subject: "Subject",
  message: "Reminder message", caption: "Instagram caption",
  objective: "Campaign objectives", scope: "Scope description", deliverables: "Planned deliverables",
  billing_contact: "Billing contact", billing_address: "Billing address",
  invoice_description: "Invoice description", payment_terms: "Payment terms",
  payment_instructions: "Payment instructions", summary: "Report summary", description: "Report description",
};
const documentFieldLimits = {
  subject: 200, objective: 1000, scope: 1000, deliverables: 1000,
  billing_contact: 700, billing_address: 700, invoice_description: 700,
  payment_terms: 700, payment_instructions: 700, summary: 1000, description: 1000,
};

function editableDocumentFields(record) {
  const { campaign, sections, fields } = record.draft;
  if (record.kind === "proposal") {
    return {
      narrative: "", objective: campaign.objective,
      scope: campaign.duration_weeks + " weeks across " + campaign.markets.join(" and ") +
        " using " + campaign.formats.join(" and ") + ".",
      deliverables: sections.find((section) => section.title === "Planned deliverables")?.items.join("\n") || "",
      ...fields,
    };
  }
  if (record.kind === "invoice") {
    return { billing_contact: "", billing_address: "",
      invoice_description: "Outdoor campaign services for " + campaign.name + ".",
      payment_terms: "", payment_instructions: "", notes: "", ...fields };
  }
  if (record.kind === "recap") return { narrative: "", summary: "", description: "", ...fields };
  return fields;
}

const documentRecords = () => state.documents.records;

window.addEventListener("beforeunload", (event) => {
  if (documentEdits.size) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function documentPayload(record) {
  return { kind: record.kind, record_id: record.id, revision: record.revision };
}

function documentDecision(record, version) {
  return record.decisions.find((entry) => entry.version === version.version);
}

function displayDocumentStatus(record, version) {
  if (version && record.local_invoice?.version === version.version) return "Locally created (simulated)";
  return version ? documentDecision(record, version)?.status || "Pending approval" :
    record.local_invoice ? "Locally created (simulated)" : record.status;
}

function documentMoney(minor) {
  return documentCurrency.format(minor / 100);
}

function documentContent(content) {
  const brief = content.campaign;
  const intro = node("div", "document-facts", node("strong", "", brief.brand + " · " + brief.name),
    paragraph(content.fields.objective ?? brief.objective),
    statList([["Markets", brief.markets.join(", ")], ["Formats", brief.formats.join(", ")],
      ["Duration", brief.duration_weeks + " weeks"], ["Schedule", brief.schedule]], "document-context"));
  const pricing = content.pricing;
  const sections = content.sections.filter((section) =>
    !("deliverables" in content.fields && section.title === "Planned deliverables"))
    .map((section) => node("section", "document-section",
    node("h3", "", section.title), node("ul", "", ...section.items.map((item) => node("li", "", item)))));
  const result = node("div", "document-content", intro);
  if (pricing) {
    result.append(node("section", "document-section",
      node("div", "section-head", node("h3", "", "Campaign pricing"),
        node("strong", "document-total", documentMoney(pricing.total_minor))),
      paragraph(pricing.currency + " · Planned allocation", "support"),
      statList(pricing.items.map((entry) => [entry.label, documentMoney(entry.minor)]), "document-price-lines")));
  }
  if (content.invoice_reference) {
    result.append(paragraph("Local invoice reference: " + content.invoice_reference, "document-reference"));
  }
  result.append(...sections);
  if (content.evidence) {
    const files = content.evidence.map((file) => {
      const link = node("a", "", file.name);
      link.href = "/api/evidence/" + file.submission + "/" + file.id;
      link.target = "_blank";
      link.rel = "noopener";
      return node("li", "", node("span", "", file.milestone + " · "), link);
    });
    result.append(node("section", "document-section", node("h3", "", "Approved milestone evidence"),
      files.length ? node("ul", "", ...files) : paragraph("No approved files are recorded in this recap.", "support")));
  }
  return result;
}

function documentNarrative(content) {
  return node("dl", "document-narrative",
    ...Object.entries(content.fields).filter(([name]) => name !== "objective").map(([name, value]) => node("div", "",
      node("dt", "", documentFieldLabels[name]), node("dd", "outreach-copy", value || "Not provided"))));
}

function documentDownloadButton(record, version) {
  const button = control("Download editable HTML", async () => {
    const target = version ? String(version.version) : "draft-" + record.revision;
    button.disabled = true;
    try {
      const response = await fetch("/api/documents/" + record.kind + "/" + record.id + "/" + target, {
        headers: { "X-Demo-Persona-Context": state.persona.context },
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "Download unavailable.");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = node("a", "");
      anchor.href = url;
      anchor.download = "fieldframe-" + record.kind + "-" + (version ? "v" + target : "draft") + ".html";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      notify("Editable HTML download prepared.");
    } catch (error) {
      notify(error.message || "Download unavailable.", true);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function documentEditor(record) {
  const saved = editableDocumentFields(record);
  const buffered = documentEdits.get(record.id);
  const values = buffered?.revision === record.revision ? buffered.fields : saved;
  const form = node("form", "outreach-editor document-editor", node("h3", "", "Edit draft"));
  const fields = Object.entries(values).map(([name, value]) => {
    const input = node(name === "subject" ? "input" : "textarea", "");
    input.value = value;
    input.maxLength = documentFieldLimits[name] ?? 4000;
    form.append(node("label", "", documentFieldLabels[name], input));
    return [name, input];
  });
  const message = paragraph("", "support");
  message.setAttribute("role", "status");
  const save = control("Save draft", () => update("document-save"));
  const submit = node("button", "primary", record.versions.length ? "Resubmit for approval" : "Submit for approval");
  const regenerate = control("Regenerate draft", () => update("document-regenerate"));
  const actions = node("div", "header-actions", save, submit, regenerate);
  let refresh;
  let download;
  if (record.kind === "recap") {
    refresh = control("Refresh production evidence", () => update("document-refresh-recap"));
    actions.append(refresh);
  }
  if (documentTypes[record.kind].download) {
    download = documentDownloadButton(record);
    actions.append(download);
  }
  function collect() {
    return Object.fromEntries(fields.map(([name, input]) => [name, input.value]));
  }
  function syncControls() {
    const current = collect();
    const dirty = Object.keys(saved).some((name) => saved[name] !== current[name]);
    if (dirty) documentEdits.set(record.id, { revision: record.revision, fields: current });
    else documentEdits.delete(record.id);
    if (refresh) refresh.disabled = dirty;
    if (download) download.disabled = dirty;
    message.textContent = dirty ? "Unsaved edits. Save to keep these changes." : "";
  }
  async function update(action) {
    if (busy || submit.disabled) return;
    const edits = collect();
    if (action === "document-submit") {
      const missing = fields.find(([name, input]) => record.kind !== "invoice" &&
        !["summary", "description"].includes(name) && !input.value.trim());
      if (missing) {
        message.textContent = "Complete the required text before submitting.";
        missing[1].focus();
        return;
      }
    }
    if (action === "document-regenerate" && !window.confirm(
      "Regenerate from the local campaign data? Generated text and any unsaved edits will be replaced. Submitted versions and Admin feedback will be kept.")) return;
    for (const [, input] of fields) input.disabled = true;
    submit.disabled = save.disabled = regenerate.disabled = true;
    if (refresh) refresh.disabled = true;
    if (download) download.disabled = true;
    let failure = "";
    const route = documentPanelRoute;
    try {
      if (await run(action, { ...documentPayload(record),
        ...(["document-save", "document-submit"].includes(action) ? { fields: edits } : {}) },
        (error) => { failure = error; })) {
        documentEdits.delete(record.id);
        const heading = $("document-heading-" + record.kind);
        if (action === "document-regenerate" && route === documentPanelRoute) {
          openDocumentPanels.set(record.id, true);
          const details = heading?.closest("details");
          if (details) details.open = true;
        }
        heading?.focus({ preventScroll: true });
      }
    } finally {
      for (const [, input] of fields) input.disabled = false;
      submit.disabled = save.disabled = regenerate.disabled = false;
      if (form.isConnected) {
        syncControls();
        if (failure) message.textContent = failure;
      }
    }
  }
  form.addEventListener("input", syncControls);
  form.addEventListener("submit", (event) => { event.preventDefault(); update("document-submit"); });
  form.append(actions, message);
  syncControls();
  return form;
}

function documentConfirmation(action, record, version, opener) {
  const title = documentTypes[record.kind].title;
  const create = action === "document-create-invoice";
  const reject = action === "document-reject";
  const context = state.persona.context;
  const label = create ? "Create local simulated invoice" : reject ? "Request changes" : "Approve version";
  const { dialog, form, message } = approvalDialog(label, opener);
  const comment = node("textarea", "");
  comment.maxLength = 2000;
  comment.required = reject;
  form.append(paragraph(title + " · v" + version.version + " · " + version.campaign.brand, "support"));
  if (create) {
    form.append(paragraph("This creates one local reference for the exact approved pricing. QuickBooks and the Production milestone are unaffected."));
  } else {
    form.append(node("label", "", reject ? "Reason for changes" : "Approval feedback (optional)", comment));
  }
  const cancel = control("Cancel", () => dialog.close());
  const submit = node("button", "primary", label);
  form.append(message, node("div", "header-actions", cancel, submit));
  form.addEventListener("submit", async () => {
    if (busy || submit.disabled) return;
    if (reject && !comment.value.trim()) {
      message.textContent = "Enter a reason for the requested changes.";
      comment.focus();
      return;
    }
    cancel.disabled = submit.disabled = comment.disabled = true;
    try {
      if (await run(action, { ...documentPayload(record), version: version.version,
        ...(create ? {} : { comment: comment.value }) }, (error) => { message.textContent = error; }, context)) {
        dialog.addEventListener("close", () => {
          ($("document-review-" + record.kind) || $("document-heading-" + record.kind))?.focus({ preventScroll: true });
        }, { once: true });
        dialog.close();
      }
    } finally {
      cancel.disabled = submit.disabled = comment.disabled = false;
    }
  });
  dialog.addEventListener("cancel", (event) => { if (submit.disabled) event.preventDefault(); });
  dialog.showModal();
}

function disclosure(key, header, ...content) {
  const panel = node("details", "document-disclosure", node("summary", "", header),
    node("div", "document-disclosure-body", ...content));
  panel.dataset.documentPanel = key;
  panel.open = openDocumentPanels.get(key) === true;
  return panel;
}

function documentHeader(heading, status, version) {
  const title = heading.textContent;
  heading.classList.add("document-disclosure-header");
  heading.replaceChildren(node("span", "document-disclosure-title", title),
    ...(version ? [node("span", "document-disclosure-version support", version)] : []),
    node("span", "document-status support", status));
  return heading;
}

function documentFeedback(label, entry) {
  return node("div", "document-decision", node("strong", "", label),
    node("div", "document-review-meta", paragraph(entry.actor, "support"), exactTime(entry.at)),
    ...(entry.comment ? [paragraph(entry.comment, "outreach-copy")] : []));
}

function documentChangeRequest(record, version) {
  return record.change_requests?.find((entry) => entry.version === version.version);
}

function revealDocumentTarget(target) {
  if (!target) return;
  const reviewDetails = target.closest(".document-review")?.querySelector(".document-disclosure");
  if (reviewDetails) reviewDetails.open = true;
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "DETAILS") parent.open = true;
  }
  target.focus();
}

function documentReview(record, version, historical = false, cardHeading = null) {
  const decision = documentDecision(record, version);
  const change = documentChangeRequest(record, version);
  const local = record.local_invoice?.version === version.version ? record.local_invoice : null;
  const heading = cardHeading || node("h3", "", documentTypes[record.kind].title);
  const panel = node("section", "document-review");
  panel.id = (historical ? "document-history-" : "document-review-") + record.kind;
  panel.tabIndex = -1;
  const key = historical || documentPanelRoute === "Approvals" ?
    record.id + "-version-" + version.version : record.id;
  const details = disclosure(key,
    documentHeader(heading, displayDocumentStatus(record, version), "v" + version.version),
    node("div", "document-review-meta", paragraph("Submitted by " + version.actor, "support"), exactTime(version.submitted_at)),
    documentContent(version), documentNarrative(version),
    ...(decision ? [documentFeedback(decision.status, decision)] : []),
    ...(change ? [documentFeedback("Changes requested after approval", change)] : []),
    ...(local ? [node("div", "document-decision",
      node("strong", "", "Local reference " + local.reference),
      node("div", "document-review-meta", paragraph("Created by " + local.actor, "support"), exactTime(local.at)))] : []));
  panel.append(details);

  const current = !historical && record.versions.at(-1)?.version === version.version;
  const actions = node("div", "header-actions");
  function confirm(label, action, className = "") {
    const button = control(label, () => {
      details.open = true;
      documentConfirmation(action, record, version, button);
    }, className);
    actions.append(button);
  }
  if (documentTypes[record.kind].download) actions.append(documentDownloadButton(record, version));
  if (current && isAdmin()) {
    if (record.status === "Pending approval" && !decision) confirm("Approve version", "document-approve", "primary");
    if (!local && (record.status === "Approved" || record.status === "Pending approval")) {
      confirm("Request changes", "document-reject");
    }
  }
  if (current && !isAdmin() && record.kind === "invoice" && record.status === "Approved" && !local) {
    confirm("Create local simulated invoice", "document-create-invoice", "primary");
  }
  if (actions.childElementCount) panel.append(actions);
  if (local) panel.append(paragraph("This local invoice has been created. It cannot be revised or replaced here.", "support"));
  return panel;
}

function documentWorkspace(kinds) {
  return node("div", "stack document-workspace", ...kinds.map(documentCard));
}

function recapsWorkspace() {
  const tabs = node("div", "header-actions approval-queue-selector recaps-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Recaps workflows");
  function select(kind) {
    activeRecapsTab = kind;
    render();
    $("recaps-tab-" + kind).focus({ preventScroll: true });
  }
  for (const [index, kind] of recapsTabs.entries()) {
    const tab = control(documentTypes[kind].title, () => select(kind));
    tab.id = "recaps-tab-" + kind;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", "recaps-panel-" + kind);
    tab.setAttribute("aria-selected", String(kind === activeRecapsTab));
    tab.tabIndex = kind === activeRecapsTab ? 0 : -1;
    tab.addEventListener("keydown", (event) => {
      const next = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      select(recapsTabs[next]);
    });
    tabs.append(tab);
  }
  const panels = recapsTabs.map((kind) => {
    const active = kind === activeRecapsTab;
    const panel = node("div", "", ...(active ? [documentCard(kind)] : []));
    panel.id = "recaps-panel-" + kind;
    panel.hidden = !active;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", "recaps-tab-" + kind);
    return panel;
  });
  return node("div", "stack document-workspace recaps-workspace", tabs, ...panels);
}

function documentCard(kind) {
  const meta = documentTypes[kind];
  const record = documentRecords()[kind];
  const heading = node("h2", "", meta.title);
  heading.id = "document-heading-" + kind;
  heading.tabIndex = -1;
  const panel = node("section", "card document-card");
  if (!record) {
    panel.append(heading, paragraph(meta.detail, "support"));
    const invoiceRequired = kind === "reminder" && !documentRecords().invoice?.local_invoice;
    panel.append(paragraph(invoiceRequired ?
      "Create an approved local simulated invoice to prepare its reminder." :
      (isAdmin() ? "The Team member prepares this draft before Admin review." :
        "Prepare a draft from the current local campaign data."), "empty"));
    if (!isAdmin() && !invoiceRequired) {
      const generate = control(meta.generate, async () => {
        if (busy) return;
        generate.disabled = true;
        generate.textContent = "Preparing…";
        try {
          const route = location.hash;
          if (await run("document-generate", { kind }) && route === location.hash) {
            revealDocumentTarget($(heading.id));
          }
        } finally {
          generate.disabled = false;
          generate.textContent = meta.generate;
        }
      }, "primary");
      panel.append(node("div", "header-actions", generate));
    }
    return panel;
  }

  const selection = documentSelections.get(kind);
  const selected = selection?.id === record.id ?
    record.versions.find((version) => version.version === selection.version) : null;
  const latest = record.versions.at(-1);
  const hasInlineHistory = inlineDocumentHistory.has(kind);
  if (selected && !hasInlineHistory) {
    const current = control("Back to current record", () => {
      documentSelections.delete(kind);
      render();
      $(heading.id)?.focus({ preventScroll: true });
    });
    panel.append(documentReview(record, selected, selection.history === true || selected !== latest, heading), node("div", "header-actions", current));
    return panel;
  }

  const editable = record.status === "Draft" || record.status === "Changes required";
  if (editable) {
    const editor = isAdmin() ? documentNarrative(record.draft) : documentEditor(record);
    const feedback = latest && (documentChangeRequest(record, latest) || documentDecision(record, latest));
    const details = disclosure(record.id, documentHeader(heading, record.status,
      latest ? "Latest submission v" + latest.version : ""),
      paragraph(meta.detail, "support"),
      ...(feedback?.status === "Changes required" ? [documentFeedback("Changes requested", feedback)] : []),
      documentContent(record.draft), editor);
    panel.append(details);
    if (!isAdmin()) {
      const label = record.status === "Changes required" ? "Revise " + meta.title.toLowerCase() : "Edit draft";
      panel.append(node("div", "header-actions document-open-editor", control(label, () => {
        revealDocumentTarget(editor.querySelector("input, textarea"));
      }, "primary")));
    }
  } else {
    panel.append(documentReview(record, latest, false, heading));
  }
  if (record.versions.length) {
    const history = historyRows(record.versions, (version) => node("li", "",
      node("div", hasInlineHistory ? "document-version-meta" : "",
        node("strong", "", "v" + version.version + " · " + displayDocumentStatus(record, version) +
          (documentChangeRequest(record, version) ? " · Changes later requested" : "")),
        exactTime(version.submitted_at)),
      control("View version " + version.version, () => {
        documentSelections.set(kind, { id: record.id, version: version.version, history: true });
        render();
        revealDocumentTarget($("document-history-" + kind) || $("document-review-" + kind));
      })));
    const historyHeading = node("summary", "", "Version history");
    historyHeading.id = "document-versions-" + kind;
    const versions = node("details", "document-versions", historyHeading, history);
    versions.dataset.documentPanel = record.id + "-history";
    versions.open = openDocumentPanels.get(versions.dataset.documentPanel) === true;
    if (hasInlineHistory && selected) {
      if (editable || selected !== latest || selection.history) {
        const isRecaps = recapsTabs.includes(kind);
        const close = control(isRecaps ? "Close version preview" : "Back to current record", () => {
          documentSelections.delete(kind);
          render();
          if (isRecaps) {
            const summary = $("document-versions-" + kind);
            summary.parentElement.open = true;
            summary.focus();
          } else {
            $("document-heading-" + kind)?.focus();
          }
        });
        panel.append(versions, node("section", "document-version-preview",
          node("div", "header-actions", close), documentReview(record, selected, true)));
        return panel;
      }
    }
    panel.append(versions);
  }
  return panel;
}

function documentApprovals() {
  const records = Object.values(documentRecords());
  const entries = records.flatMap((record) => record.versions.map((version) => ({ record, version })));
  entries.sort((a, b) => Number(displayDocumentStatus(b.record, b.version) === "Pending approval") -
    Number(displayDocumentStatus(a.record, a.version) === "Pending approval") ||
    b.version.submitted_at.localeCompare(a.version.submitted_at));
  const rows = entries.map(({ record, version }) => node("li", "",
    node("div", "", node("strong", "", documentTypes[record.kind].title + " · v" + version.version),
      paragraph(version.campaign.brand + " · " + displayDocumentStatus(record, version), "support"),
      exactTime(version.submitted_at)),
    control("View submission", () => {
      selectedDocumentReview = { id: record.id, version: version.version };
      render();
      revealDocumentTarget($("document-review-" + record.kind));
    })));
  const selected = entries.find(({ record, version }) =>
    selectedDocumentReview?.id === record.id && selectedDocumentReview.version === version.version);
  const queue = card("Campaign document approvals",
    paragraph(isAdmin() ? "Review the exact submitted version." : "View submitted campaign work and Admin decisions.", "support"),
    entries.length ? node("ul", "rows", ...rows) : paragraph("No campaign documents have been submitted.", "empty"));
  if (!selected) return queue;
  return node("div", "stack document-workspace", queue,
    node("div", "card document-card", documentReview(selected.record, selected.version)));
}

function documentActivity() {
  return card("Campaign document activity", paragraph("Local proposal, billing, recap and social preparation.", "support"),
    historyRows(state.documents.activity, (entry) => node("li", "",
      node("div", "", paragraph(entry.message), paragraph(entry.actor, "support")), exactTime(entry.at))));
}

render();
load();
