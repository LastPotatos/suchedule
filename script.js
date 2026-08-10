(() => {
  "use strict";

  const CSV_URL = "./sabanci_courses.csv";
  const SAVE_SLOTS_KEY = "suScheduleNamedSlotsV2";
  const PREVIOUS_SAVE_SLOTS_KEY = "suScheduleSaveSlotsV1";
  const LEGACY_SAVE_KEY = "suScheduleSelectionV2";
  const START_MIN = 8 * 60 + 40;
  const END_MIN = 19 * 60 + 30;
  const SLOT_HEIGHT = 64;
  const DAYS = [
    {name:"Monday", code:"M"},
    {name:"Tuesday", code:"T"},
    {name:"Wednesday", code:"W"},
    {name:"Thursday", code:"R"},
    {name:"Friday", code:"F"}
  ];

  const state = {
    sections: [],
    courses: [],
    selected: new Set(),
    filteredCourses: [],
    expandedCourses: new Set()
  };

  const $ = id => document.getElementById(id);
  const fileInput = $("fileInput");
  const dropZone = $("dropZone");
  const reloadCsvBtn = $("reloadCsvBtn");
  const csvStatus = $("csvStatus");
  const csvSourceLabel = $("csvSourceLabel");
  const controls = $("controls");
  const courseList = $("courseList");
  const scheduleWrap = $("scheduleWrap");
  const searchFieldFilter = $("searchFieldFilter");
  const creditFilter = $("creditFilter");
  const fitFilter = $("fitFilter");
  const search = $("search");
  const conflictNote = $("conflictNote");
  const stats = $("stats");
  const selectedSummaryWrap = $("selectedSummaryWrap");
  const selectedSummaryLabel = $("selectedSummaryLabel");
  const selectedSummaryList = $("selectedSummaryList");
  const saveSlotSelect = $("saveSlotSelect");
  const renameSlotInput = $("renameSlotInput");
  const addSaveSlotBtn = $("addSaveSlotBtn");
  const renameSaveSlotBtn = $("renameSaveSlotBtn");
  const deleteSaveBtn = $("deleteSaveBtn");
  const saveStatus = $("saveStatus");

  dropZone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", event => loadFile(event.target.files[0]));

  ["dragenter","dragover"].forEach(type => {
    dropZone.addEventListener(type, event => {
      event.preventDefault();
      dropZone.classList.add("drag");
    });
  });

  ["dragleave","drop"].forEach(type => {
    dropZone.addEventListener(type, event => {
      event.preventDefault();
      dropZone.classList.remove("drag");
    });
  });

  dropZone.addEventListener("drop", event => loadFile(event.dataTransfer.files[0]));
  reloadCsvBtn.addEventListener("click", loadCSVFromGitHub);

  search.addEventListener("input", renderCourseList);
  searchFieldFilter.addEventListener("change", () => {
    const placeholders = {
      coursecode:"Search course code, e.g. CS 204...",
      instructor:"Search instructor name..."
    };

    search.placeholder =
      placeholders[searchFieldFilter.value] || "Search...";
    renderCourseList();
  });
  creditFilter.addEventListener("change", renderCourseList);
  fitFilter.addEventListener("change", renderCourseList);

  function sanitizeSlotName(value, fallback = "Untitled schedule") {
    const name = String(value || "").trim().replace(/\s+/g, " ");
    return (name || fallback).slice(0, 60);
  }

  function makeSlotId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }

    return `slot-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeStoredSlot(value, index = 0) {
    if (!value || typeof value !== "object") return null;
    if (!Array.isArray(value.selected)) return null;

    return {
      id:String(value.id || makeSlotId()),
      name:sanitizeSlotName(value.name, `Schedule ${index + 1}`),
      selected:value.selected,
      savedAt:value.savedAt || ""
    };
  }

  function writeSaveSlots(slots) {
    localStorage.setItem(SAVE_SLOTS_KEY, JSON.stringify(slots));
  }

  function readSaveSlots() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SAVE_SLOTS_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];

      const normalized = parsed
        .map((slot, index) => normalizeStoredSlot(slot, index))
        .filter(Boolean);

      // Keep IDs/names normalized.
      if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
        writeSaveSlots(normalized);
      }

      return normalized;
    } catch (error) {
      console.warn("Could not read schedule save slots.", error);
      return [];
    }
  }

  function migrateOldSaveDataOnce() {
    if (localStorage.getItem(SAVE_SLOTS_KEY) !== null) return;

    let migrated = [];

    try {
      const previousRaw = localStorage.getItem(PREVIOUS_SAVE_SLOTS_KEY);

      if (previousRaw !== null) {
        const previous = JSON.parse(previousRaw);

        if (Array.isArray(previous)) {
          migrated = previous
            .map((slot, index) => normalizeStoredSlot(slot, index))
            .filter(Boolean);
        } else if (previous && typeof previous === "object") {
          migrated = Object.keys(previous)
            .map(Number)
            .filter(Number.isInteger)
            .filter(key => key > 0)
            .sort((a, b) => a - b)
            .map((key, index) => {
              const slot = normalizeStoredSlot(previous[String(key)], index);
              if (!slot) return null;
              slot.name = sanitizeSlotName(slot.name, `Schedule ${key}`);
              return slot;
            })
            .filter(Boolean);
        }
      }

      if (!migrated.length) {
        const legacy = JSON.parse(localStorage.getItem(LEGACY_SAVE_KEY) || "[]");
        if (Array.isArray(legacy) && legacy.length) {
          migrated = [{
            id:makeSlotId(),
            name:"Imported schedule",
            selected:legacy,
            savedAt:new Date().toISOString()
          }];
        }
      }
    } catch (error) {
      console.warn("Could not migrate old save data.", error);
      migrated = [];
    }

    writeSaveSlots(migrated);

    // Old keys are removed so deleted slots cannot reappear.
    localStorage.removeItem(PREVIOUS_SAVE_SLOTS_KEY);
    localStorage.removeItem(LEGACY_SAVE_KEY);
  }

  function currentSlotId() {
    return saveSlotSelect.value || "";
  }

  function currentSlot(slots = readSaveSlots()) {
    const id = currentSlotId();
    return slots.find(slot => slot.id === id) || null;
  }

  function setSaveStatus(message) {
    saveStatus.textContent = message;
    window.clearTimeout(setSaveStatus.timeoutId);

    if (message) {
      setSaveStatus.timeoutId = window.setTimeout(() => {
        saveStatus.textContent = "";
      }, 2200);
    }
  }

  function savedSelectionCreditText(selectedKeys) {
    if (!Array.isArray(selectedKeys) || !selectedKeys.length) {
      return "0 credits";
    }

    // Before the CSV finishes loading we cannot map stored section keys
    // back to course credits yet. refreshSaveSlotUI() runs again after load.
    if (!state.sections.length) {
      return "credits loading…";
    }

    const selectedSet = new Set(selectedKeys);
    const uniqueCourses = new Map();

    state.sections.forEach(section => {
      if (!selectedSet.has(section.key) || isLabOrRecitation(section)) return;

      const courseKey = `${section.subject}:${canonicalCourseNumber(section)}`;

      if (!uniqueCourses.has(courseKey)) {
        uniqueCourses.set(courseKey, numericCredits(section.credits));
      } else if (uniqueCourses.get(courseKey) === null) {
        uniqueCourses.set(courseKey, numericCredits(section.credits));
      }
    });

    const credits = [...uniqueCourses.values()];
    const knownTotal = credits.reduce(
      (sum, value) => sum + (value ?? 0),
      0
    );
    const unknownCount = credits.filter(value => value === null).length;

    return (
      `${formatCredits(knownTotal)} credits` +
      (unknownCount ? ` + ${unknownCount} unknown` : "")
    );
  }

  function refreshSaveSlotUI(preferredId = currentSlotId()) {
    const slots = readSaveSlots();

    if (!slots.length) {
    saveSlotSelect.innerHTML =
      `<option value="">No save slots</option>`;

    saveSlotSelect.value = "";

    renameSlotInput.value = "";
    renameSlotInput.hidden = true;
    renameSlotInput.disabled = true;

    updateSaveSlotButtons();
    return;
  }

    saveSlotSelect.innerHTML = slots.map(slot => {
      const status = savedSelectionCreditText(slot.selected);

      return `<option value="${esc(slot.id)}">${esc(slot.name)} · ${esc(status)}</option>`;
    }).join("");

    const requestedExists = slots.some(slot => slot.id === preferredId);
    saveSlotSelect.value = requestedExists ? preferredId : slots[0].id;

    const selected = currentSlot(slots);

    renameSlotInput.hidden = true;
    renameSlotInput.disabled = false;
    renameSlotInput.value = selected?.name || "";

    updateSaveSlotButtons();
  }
  function loadSlotIntoSchedule(slot, showStatus = true) {
    if (!slot || !state.sections.length) return;

    normalizeExclusiveSelection(slot.selected);
    renderAll();

    if (showStatus) {
      setSaveStatus(`Loaded ${slot.name}`);
    }
  }
  function updateSaveSlotButtons() {
  const slots = readSaveSlots();
  const slot = currentSlot(slots);
  const hasSlot = Boolean(slot);

  saveSlotSelect.disabled = !slots.length;
  renameSlotInput.disabled = !hasSlot;
  renameSaveSlotBtn.disabled = !hasSlot;
  deleteSaveBtn.disabled = !hasSlot;

  addSaveSlotBtn.disabled = false;
}

  function ensureActiveSlotForAutosave() {
    let slots = readSaveSlots();
    let slot = currentSlot(slots);

    if (slot) return {slots, slot};

    slot = {
      id:makeSlotId(),
      name:`Schedule ${slots.length + 1}`,
      selected:[],
      savedAt:""
    };

    slots.push(slot);
    writeSaveSlots(slots);
    refreshSaveSlotUI(slot.id);

    return {slots, slot};
  }

  function autosaveCurrentSelection() {
    const {slots, slot} = ensureActiveSlotForAutosave();

    slot.selected = [...state.selected];
    slot.savedAt = new Date().toISOString();

    writeSaveSlots(slots);
    refreshSaveSlotUI(slot.id);
    setSaveStatus("Autosaved");
  }

saveSlotSelect.addEventListener("change", event => {
    event.preventDefault();

    const slot = currentSlot();

    renameSlotInput.hidden = true;
    renameSlotInput.value = slot?.name || "";

    updateSaveSlotButtons();

    if (slot) {
      loadSlotIntoSchedule(slot);
    }
  });

  addSaveSlotBtn.addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation();

  const slots = readSaveSlots();

  const defaultName =
    `Schedule ${slots.length + 1}`;

  const entered = prompt(
    "Name the new schedule:",
    defaultName
  );

  if (entered === null) return;

  const name = sanitizeSlotName(
    entered,
    defaultName
  );

  const slot = {
    id: makeSlotId(),
    name,
    selected: [],
    savedAt: ""
  };

  slots.push(slot);
  writeSaveSlots(slots);

  refreshSaveSlotUI(slot.id);

  if (state.sections.length) {
    state.selected.clear();
    renderAll();
  }

  setSaveStatus("Slot created");
});

  deleteSaveBtn.addEventListener("click", event => {
    // Explicitly block every default browser action.
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const deletedId = currentSlotId();
    if (!deletedId) return false;

    const slots = readSaveSlots();
    const deletedIndex = slots.findIndex(slot => slot.id === deletedId);
    if (deletedIndex === -1) return false;

    const deletedName = slots[deletedIndex].name;

    // Remove the exact save by immutable ID.
    const remaining = slots.filter(slot => slot.id !== deletedId);
    writeSaveSlots(remaining);

    const nextSlot =
      remaining[Math.min(deletedIndex, remaining.length - 1)] ||
      remaining[remaining.length - 1] ||
      null;

    refreshSaveSlotUI(nextSlot?.id || "");

    if (state.sections.length) {
      if (nextSlot) {
        loadSlotIntoSchedule(nextSlot, false);
      } else {
        state.selected.clear();
        renderAll();
      }
    }

    setSaveStatus(`Deleted ${deletedName}`);

    return false;
  });

  migrateOldSaveDataOnce();
  refreshSaveSlotUI();

  function setCSVStatus(message, kind = "") {
    csvStatus.textContent = message;
    csvStatus.className = `csv-status${kind ? " " + kind : ""}`;
  }

  function loadCSVText(csvText, sourceLabel) {
    try {
      const rows = parseCSV(csvText);
      state.sections = groupRows(rows);
      state.courses = groupCourses(state.sections);

      if (!state.sections.length || !state.courses.length) {
        throw new Error("No recognizable course rows were found.");
      }

      state.selected.clear();
      state.expandedCourses.clear();
      controls.style.display = "";
      selectedSummaryWrap.style.display = "";
      populateFilters();
      refreshSaveSlotUI();

      const activeSlot = currentSlot();
      if (activeSlot) {
        normalizeExclusiveSelection(activeSlot.selected);
      }

      renderAll();

      csvSourceLabel.textContent = sourceLabel;
      setCSVStatus(
        `${state.courses.length} courses and ${state.sections.length} sections loaded.`,
        "ok"
      );
    } catch (error) {
      console.error(error);
      setCSVStatus(`CSV could not be parsed: ${error.message}`, "error");
      scheduleWrap.innerHTML =
        `<div class="empty">The course CSV could not be loaded. Use the manual file picker or fix sabanci_courses.csv in the repository.</div>`;
    }
  }

  async function loadCSVFromGitHub() {
    reloadCsvBtn.disabled = true;
    csvSourceLabel.textContent = "Loading sabanci_courses.csv from GitHub…";
    setCSVStatus("Fetching the latest version…", "loading");

    try {
      const separator = CSV_URL.includes("?") ? "&" : "?";
      const response = await fetch(
        `${CSV_URL}${separator}cacheBust=${Date.now()}`,
        {cache:"no-store"}
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const csvText = await response.text();
      loadCSVText(csvText, "Using sabanci_courses.csv from GitHub");
    } catch (error) {
      console.error(error);
      csvSourceLabel.textContent = "GitHub CSV was not found";
      setCSVStatus(
        "Place sabanci_courses.csv beside index.html, then press Reload GitHub CSV. Manual upload still works.",
        "error"
      );
      scheduleWrap.innerHTML =
        `<div class="empty">Could not load sabanci_courses.csv from the website repository.</div>`;
    } finally {
      reloadCsvBtn.disabled = false;
    }
  }

  function loadFile(file) {
    if (!file) return;

    if (!/\.csv$/i.test(file.name)) {
      alert("Please choose a CSV file.");
      return;
    }

    setCSVStatus(`Reading ${file.name}…`, "loading");

    const reader = new FileReader();
    reader.onerror = () => {
      setCSVStatus("The selected file could not be read.", "error");
    };

    reader.onload = () => {
      loadCSVText(reader.result, `Using manually selected file: ${file.name}`);
    };

    reader.readAsText(file, "UTF-8");
  }

  function detectDelimiter(text) {
    const first = text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] || "";
    const commas = (first.match(/,/g) || []).length;
    const semicolons = (first.match(/;/g) || []).length;
    return semicolons > commas ? ";" : ",";
  }

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, "");
    const delimiter = detectDelimiter(text);
    const table = [];
    let row = [];
    let field = "";
    let quoted = false;

    for (let index = 0; index < text.length; index++) {
      const character = text[index];

      if (quoted) {
        if (character === '"' && text[index + 1] === '"') {
          field += '"';
          index++;
        } else if (character === '"') {
          quoted = false;
        } else {
          field += character;
        }
      } else if (character === '"') {
        quoted = true;
      } else if (character === delimiter) {
        row.push(field);
        field = "";
      } else if (character === "\n") {
        row.push(field.replace(/\r$/, ""));
        table.push(row);
        row = [];
        field = "";
      } else {
        field += character;
      }
    }

    if (field.length || row.length) {
      row.push(field.replace(/\r$/, ""));
      table.push(row);
    }

    if (table.length < 2) return [];

    const headers = table[0].map(normalizeHeader);

    return table.slice(1)
      .filter(values => values.some(value => String(value).trim()))
      .map(values => {
        const object = {};
        headers.forEach((header, index) => {
          object[header] = (values[index] ?? "").trim();
        });
        return object;
      });
  }

  function normalizeHeader(header) {
    const normalized = String(header)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

    const aliases = {
      crn:"crn",
      subject:"subject",
      course:"course",
      coursenumber:"course",
      section:"section",
      title:"title",
      credits:"credits",
      meetingtype:"meetingtype",
      type:"meetingtype",
      time:"time",
      days:"days",
      location:"location",
      where:"location",
      daterange:"daterange",
      scheduletype:"scheduletype",
      instructors:"instructors",
      instructor:"instructors"
    };

    return aliases[normalized] || normalized;
  }

  function groupRows(rows) {
    const map = new Map();

    rows.forEach(row => {
      const subject = (row.subject || "").toUpperCase();
      const course = row.course || "";
      const section = row.section || "";
      const crn = row.crn || "";
      const title = row.title || `${subject} ${course}`;
      const key = crn
        ? `CRN:${crn}`
        : `${subject}:${course}:${section}:${title}`;

      if (!map.has(key)) {
        map.set(key, {
          key,
          subject,
          course,
          section,
          crn,
          title,
          credits: row.credits || "",
          instructors: new Set(),
          meetings: []
        });
      }

      const group = map.get(key);

      if (!group.credits && row.credits) group.credits = row.credits;
      if (row.instructors) group.instructors.add(row.instructors);

      const meeting = parseMeeting(row);
      if (meeting) group.meetings.push(meeting);
    });

    return [...map.values()]
      .map(group => ({
        ...group,
        instructors:[...group.instructors]
      }))
      .sort((first, second) =>
        `${first.subject} ${first.course} ${first.section}`.localeCompare(
          `${second.subject} ${second.course} ${second.section}`,
          undefined,
          {numeric:true}
        )
      );
  }

  function canonicalCourseNumber(section) {
    const raw = String(section.course || "")
      .toUpperCase()
      .replace(/\s+/g, "")
      .trim();

    if (!raw) return "";

    if (isLabOrRecitation(section)) {
      const numericBase = raw.match(/^(\d+)/);
      if (numericBase) return numericBase[1];

      return raw.replace(
        /(?:[-_]?(?:LABORATORY|LAB|DISCUSSION|DISC|DIS|RECITATION|RECIT|REC|TUTORIAL|TUT|L|R|D))\d*$/i,
        ""
      ) || raw;
    }

    return raw;
  }

  function cleanCourseTitle(title) {
    const cleaned = String(title || "")
      .replace(
        /\s*[-–—:()]?\s*\b(?:laboratory|lab|discussion|disc|recitation|recit|tutorial)\b.*$/i,
        ""
      )
      .replace(/\s+/g, " ")
      .trim();

    return cleaned || String(title || "").trim();
  }

  function groupCourses(sections) {
    const map = new Map();

    sections.forEach(section => {
      const normalizedSubject = String(section.subject || "")
        .toUpperCase()
        .replace(/\s+/g, "")
        .trim();
      const normalizedCourse = canonicalCourseNumber(section);
      const key = `${normalizedSubject}:${normalizedCourse}`;

      if (!map.has(key)) {
        map.set(key, {
          key,
          subject:normalizedSubject || section.subject,
          course:normalizedCourse || section.course,
          title:"",
          sections:[]
        });
      }

      map.get(key).sections.push(section);
    });

    return [...map.values()]
      .map(course => {
        const mainSections = course.sections
          .filter(section => !isLabOrRecitation(section))
          .sort((first, second) =>
            String(first.section).localeCompare(
              String(second.section),
              undefined,
              {numeric:true}
            )
          );

        const auxiliarySections = course.sections
          .filter(isLabOrRecitation)
          .sort((first, second) => {
            const typeComparison = auxiliaryLabel(first).localeCompare(
              auxiliaryLabel(second)
            );

            if (typeComparison) return typeComparison;

            return String(first.section).localeCompare(
              String(second.section),
              undefined,
              {numeric:true}
            );
          });

        const preferredSection = mainSections[0] || auxiliarySections[0];
        const creditSource = [...mainSections, ...auxiliarySections]
          .find(section => numericCredits(section.credits) !== null);
        const preferredTitle = mainSections
          .map(section => cleanCourseTitle(section.title))
          .find(Boolean) ||
          auxiliarySections
            .map(section => cleanCourseTitle(section.title))
            .find(Boolean) ||
          preferredSection?.title ||
          `${course.subject} ${course.course}`;

        return {
          ...course,
          course:preferredSection
            ? canonicalCourseNumber(preferredSection)
            : course.course,
          title:preferredTitle,
          credits:creditSource?.credits || "",
          mainSections,
          auxiliarySections,
          sections:[...mainSections, ...auxiliarySections]
        };
      })
      .sort((first, second) =>
        `${first.subject} ${first.course}`.localeCompare(
          `${second.subject} ${second.course}`,
          undefined,
          {numeric:true}
        )
      );
  }

  function parseMeeting(row) {
    const range = parseTimeRange(row.time || "");
    const days = parseDays(row.days || "");

    if (!range || !days.length) return null;

    return {
      start:range[0],
      end:range[1],
      days,
      timeText:row.time || "",
      location:row.location || "",
      type:row.meetingtype || "",
      instructor:row.instructors || ""
    };
  }

  function parseTimeRange(value) {
    const text = String(value)
      .trim()
      .toLowerCase()
      .replace(/\./g, "");

    if (!text || /tba|arranged/.test(text)) return null;

    const matches = [...text.matchAll(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/g)];
    if (matches.length < 2) return null;

    const minutes = matches.slice(0, 2).map(match => {
      let hour = Number(match[1]);
      const minute = Number(match[2] || 0);
      const period = match[3];

      if (period === "pm" && hour !== 12) hour += 12;
      if (period === "am" && hour === 12) hour = 0;

      return hour * 60 + minute;
    });

    if (!matches[0][3] && matches[1][3]) {
      const endingPeriod = matches[1][3];
      let startingHour = Number(matches[0][1]);
      const startingMinute = Number(matches[0][2] || 0);

      if (endingPeriod === "pm" && startingHour < 8) startingHour += 12;
      minutes[0] = startingHour * 60 + startingMinute;
    }

    return minutes[1] > minutes[0] ? minutes : null;
  }

  function parseDays(value) {
    let text = String(value).trim();
    if (!text || /tba|arranged/i.test(text)) return [];

    const words = {
      monday:"M",
      mon:"M",
      pazartesi:"M",
      tuesday:"T",
      tue:"T",
      sali:"T",
      "salı":"T",
      wednesday:"W",
      wed:"W",
      carsamba:"W",
      "çarşamba":"W",
      thursday:"R",
      thu:"R",
      persembe:"R",
      "perşembe":"R",
      friday:"F",
      fri:"F",
      cuma:"F"
    };

    const lower = text.toLowerCase();
    const found = [];

    Object.entries(words).forEach(([word, code]) => {
      if (
        new RegExp(`\\b${escapeRegExp(word)}\\b`, "i").test(lower) &&
        !found.includes(code)
      ) {
        found.push(code);
      }
    });

    if (found.length) {
      return DAYS.map(day => day.code).filter(code => found.includes(code));
    }

    text = text
      .toUpperCase()
      .replace(/TH/g, "R")
      .replace(/TU/g, "T")
      .replace(/[^MTWRF]/g, "");

    return [...new Set([...text])]
      .filter(code => DAYS.some(day => day.code === code));
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function sectionCategory(section) {
    const text = `${section.title || ""} ${section.section || ""} ${section.meetings
      .map(meeting => meeting.type || "")
      .join(" ")}`;

    if (/\blab|laboratory\b/i.test(text)) return "lab";
    if (/\bdiscussion|disc\b/i.test(text)) return "discussion";
    if (/\brecitation|recit\b/i.test(text)) return "recitation";
    if (/\btutorial\b/i.test(text)) return "tutorial";
    return "lecture";
  }

  function isLabOrRecitation(section) {
    return sectionCategory(section) !== "lecture";
  }

  function numericCredits(value) {
    const match = String(value || "")
      .replace(",", ".")
      .match(/\d+(?:\.\d+)?/);

    return match ? Number(match[0]) : null;
  }

  function formatCredits(value) {
    if (value === null || !Number.isFinite(value)) return "?";
    return Number.isInteger(value)
      ? String(value)
      : String(Number(value.toFixed(2)));
  }

  function populateFilters() {
    const creditValues = [...new Set(
      state.courses
        .map(course => numericCredits(course.credits))
        .filter(value => value !== null)
    )].sort((first, second) => first - second);

    creditFilter.innerHTML =
      `<option value="">All credits</option>` +
      creditValues.map(value =>
        `<option value="${value}">${esc(formatCredits(value))} credit${value === 1 ? "" : "s"}</option>`
      ).join("") +
      `<option value="unknown">Unknown credits</option>`;
  }

  function courseForSection(section) {
    return state.courses.find(course =>
      course.sections.some(candidate => candidate.key === section.key)
    ) || null;
  }

  function clearCourseSelection(courseKey) {
    const course = state.courses.find(item => item.key === courseKey);
    if (!course) return;

    course.sections.forEach(section => state.selected.delete(section.key));
    autosaveCurrentSelection();
    renderAll();
  }

  function openCourseInList(courseKey) {
    const course = state.courses.find(item => item.key === courseKey);
    if (!course) return;

    search.value = "";
    creditFilter.value = "";
    fitFilter.value = "";
    state.expandedCourses.clear();
    state.expandedCourses.add(courseKey);
    renderCourseList();

    requestAnimationFrame(() => {
      const details = [...courseList.querySelectorAll(".course-group")]
        .find(item => item.dataset.courseKey === courseKey);

      if (details) {
        details.open = true;
        details.scrollIntoView({behavior:"smooth", block:"center"});
      }
    });
  }

  function renderAll() {
    renderCourseList();
    renderSelectedSummary();
    renderSchedule();
  }

  function auxiliaryKind(section) {
    return sectionCategory(section);
  }

  function categoryFeasibility(sections) {
    if (!sections.length) return null;

    const results = sections.map(section => evaluateSectionFit(section));
    const fittingCount = results.filter(result => result.kind === "ok").length;
    const unknownCount = results.filter(result => result.kind === "unknown").length;

    if (fittingCount > 0) {
      return {
        kind:"ok",
        fittingCount,
        total:sections.length
      };
    }

    if (unknownCount > 0) {
      return {
        kind:"unknown",
        fittingCount:0,
        total:sections.length
      };
    }

    return {
      kind:"bad",
      fittingCount:0,
      total:sections.length
    };
  }

  function courseFitSummary(course) {
    const categories = [];

    const lectureResult = categoryFeasibility(course.mainSections);
    if (lectureResult) {
      categories.push({
        label:"lecture",
        ...lectureResult
      });
    }

    const labs = course.auxiliarySections.filter(
      section => auxiliaryKind(section) === "lab"
    );
    const discussions = course.auxiliarySections.filter(
      section => auxiliaryKind(section) === "discussion"
    );
    const recitations = course.auxiliarySections.filter(
      section => auxiliaryKind(section) === "recitation"
    );
    const tutorials = course.auxiliarySections.filter(
      section => auxiliaryKind(section) === "tutorial"
    );

    [
      ["lab", labs],
      ["discussion", discussions],
      ["recitation", recitations],
      ["tutorial", tutorials]
    ].forEach(([label, sections]) => {
      const result = categoryFeasibility(sections);
      if (result) categories.push({label, ...result});
    });

    return categories;
  }

  function overallCourseFit(course) {
    const categories = courseFitSummary(course);

    if (!categories.length) return "unknown";

    const hasBad = categories.some(category => category.kind === "bad");
    const hasUnknown = categories.some(category => category.kind === "unknown");
    const hasGood = categories.some(category => category.kind === "ok");

    if (!hasBad && !hasUnknown) return "fits";
    if (hasBad && hasGood) return "partial";
    if (hasUnknown && !hasBad) return "unknown";
    if (hasUnknown && hasGood) return "partial";
    return "nofit";
  }

  function renderCourseFitSummary(course) {
    const categories = courseFitSummary(course);
    if (!categories.length) return "";

    return `<div class="course-fit-summary">${categories.map(category => {
      let text;

      if (category.kind === "ok") {
        text = `${category.fittingCount}/${category.total} ${category.label} fit`;
      } else if (category.kind === "unknown") {
        text = `${category.label} fit unknown`;
      } else {
        text = `No ${category.label} fits`;
      }

      return `<span class="course-fit-pill ${category.kind}">${esc(text)}</span>`;
    }).join("")}</div>`;
  }

  function categoryDisplayName(category) {
    const labels = {
      lecture:"Lecture sections",
      discussion:"Discussion sections",
      recitation:"Recitation sections",
      lab:"Lab sections",
      tutorial:"Tutorial sections"
    };

    return labels[category] || "Sections";
  }

  function groupedSectionCategories(course) {
    const order = ["lecture", "discussion", "recitation", "lab", "tutorial"];

    return order
      .map(category => ({
        category,
        sections:course.sections.filter(
          section => sectionCategory(section) === category
        )
      }))
      .filter(group => group.sections.length);
  }

  function selectSectionExclusively(sectionKey) {
    const section = state.sections.find(item => item.key === sectionKey);
    if (!section) return;

    const course = state.courses.find(item =>
      item.sections.some(candidate => candidate.key === sectionKey)
    );
    if (!course) return;

    const category = sectionCategory(section);

    course.sections.forEach(candidate => {
      if (sectionCategory(candidate) === category) {
        state.selected.delete(candidate.key);
      }
    });

    state.selected.add(sectionKey);
  }

  function normalizeExclusiveSelection(keys) {
    state.selected.clear();

    keys.forEach(key => {
      if (state.sections.some(section => section.key === key)) {
        selectSectionExclusively(key);
      }
    });
  }

  function renderCourseList() {
    const query = search.value.trim().toLowerCase();
    const compactQuery = query.replace(/[^a-z0-9]/g, "");
    const searchField = searchFieldFilter.value;
    const credit = creditFilter.value;
    const fitStatus = fitFilter.value;

    state.filteredCourses = state.courses.filter(course => {
      const courseCredit = numericCredits(course.credits);
      const matchesCredit =
        !credit ||
        (credit === "unknown"
          ? courseCredit === null
          : courseCredit === Number(credit));

      const searchValues = {
        coursecode:[
          `${course.subject || ""} ${course.course || ""}`,
          `${course.subject || ""}${course.course || ""}`
        ],
        instructor:course.sections.flatMap(section => section.instructors || [])
      };

      const searchable = (searchValues[searchField] || [])
        .join(" ")
        .toLowerCase();
      const compactSearchable = searchable.replace(/[^a-z0-9]/g, "");
      const matchesQuery =
        !query ||
        searchable.includes(query) ||
        (compactQuery && compactSearchable.includes(compactQuery));

      const courseFit = overallCourseFit(course);
      const matchesFit =
        !fitStatus ||
        courseFit === fitStatus;

      return (
        matchesCredit &&
        matchesFit &&
        matchesQuery
      );
    });

    const selectedSections = state.selected.size;
    stats.textContent =
      `${state.courses.length} courses · ${state.sections.length} sections · ` +
      `${selectedSections} selected · ${state.filteredCourses.length} visible`;

    if (!state.filteredCourses.length) {
      courseList.innerHTML = `<div class="empty">No matching course found.</div>`;
      return;
    }

    courseList.innerHTML = state.filteredCourses.map(course => {
      const selectedCount = course.sections.filter(section =>
        state.selected.has(section.key)
      ).length;
      const categoryGroups = groupedSectionCategories(course);
      const countParts = categoryGroups.map(group => {
        const label = group.category === "recitation"
          ? "recit"
          : group.category;

        return `${group.sections.length} ${label}${group.sections.length === 1 ? "" : "s"}`;
      });

      const auxiliaryCount = course.sections.filter(
        section => sectionCategory(section) !== "lecture"
      ).length;
      const open = state.expandedCourses.has(course.key) ? " open" : "";

      return `<details class="course-group" data-course-key="${esc(course.key)}"${open}>
        <summary>
          <div class="course-heading">
            <div class="course-code">${esc(course.subject)} ${esc(course.course)}</div>
            <div class="course-name">${esc(course.title)}</div>
            <div>
              ${selectedCount
                ? `<span class="badge selected">${selectedCount} selected</span>`
                : ""}
              
            </div>
          </div>
          <div class="course-summary-side">
            <div class="course-credit">${esc(formatCredits(numericCredits(course.credits)))} credits</div>
            <div class="section-count">${esc(countParts.join(" · ") || "No sections")}</div>
            ${renderCourseFitSummary(course)}
            <div class="expand-label">Select sections</div>
          </div>
        </summary>

        <div class="section-list">
          ${categoryGroups.map(group => `
            <div class="${group.category === "lecture" ? "" : "auxiliary-group"}">
              <div class="${group.category === "lecture" ? "lecture-heading" : "auxiliary-heading"}">
                ${esc(categoryDisplayName(group.category))}
                <span style="font-weight:500;text-transform:none;letter-spacing:0">
                  · choose one
                </span>
              </div>
              <div class="${group.category === "lecture" ? "" : "auxiliary-options"}">
                ${group.sections.map(section =>
                  renderSectionOption(section, group.category !== "lecture")
                ).join("")}
              </div>
            </div>
          `).join("")}

          ${!categoryGroups.length
            ? `<div class="selected-summary-empty">No selectable sections found.</div>`
            : ""}
        </div>
      </details>`;
    }).join("");

    courseList.querySelectorAll(".course-group").forEach(details => {
      details.addEventListener("toggle", () => {
        const key = details.dataset.courseKey;

        if (details.open) {
          state.expandedCourses.clear();
          state.expandedCourses.add(key);

          courseList.querySelectorAll(".course-group").forEach(other => {
            if (other !== details && other.open) other.open = false;
          });
        } else {
          state.expandedCourses.delete(key);
        }
      });
    });

    courseList.querySelectorAll("input[data-section-key]").forEach(checkbox => {
      checkbox.addEventListener("change", () => {
        const key = checkbox.dataset.sectionKey;

        if (checkbox.checked) {
          selectSectionExclusively(key);
        } else {
          state.selected.delete(key);
        }

        autosaveCurrentSelection();
        renderAll();
      });
    });
  }

  function renderSectionOption(section, compact = false) {
    const checked = state.selected.has(section.key);
    const fit = evaluateSectionFit(section);
    const auxiliary = isLabOrRecitation(section);
    const meetings = section.meetings.length
      ? section.meetings.map(meeting =>
          `${meeting.days.join("")} ${formatMinutes(meeting.start)}–${formatMinutes(meeting.end)}` +
          `${meeting.location ? " · " + meeting.location : ""}` +
          `${meeting.type ? " · " + meeting.type : ""}`
        ).join("<br>")
      : "Time not announced";

    let optionClass = "section-option" + (compact ? " compact" : "");
    if (checked) optionClass += " selected-section";
    if (fit.kind === "bad") optionClass += " conflicting-section";

    const fitLabel = checked
      ? (fit.kind === "bad" ? "Selected · conflict" : "Selected")
      : fit.label;

    return `<label class="${optionClass}">
      <input
        type="checkbox"
        data-section-key="${esc(section.key)}"
        ${checked ? "checked" : ""}
      >
      <span class="section-main">
        <span class="section-top">
          <span>
            <span class="section-title">Section ${esc(section.section || "?")}</span>
            ${auxiliary ? `<span class="badge aux">${esc(auxiliaryLabel(section))}</span>` : ""}
          </span>
          <span class="fit-status ${fit.kind}">${esc(fitLabel)}</span>
        </span>

        <span class="section-meta">
          ${meetings}
          ${section.instructors.length ? `<br>${esc(section.instructors.join(", "))}` : ""}
        </span>

        ${fit.detail
          ? `<div class="fit-detail ${fit.kind}">${esc(fit.detail)}</div>`
          : ""}
      </span>
    </label>`;
  }

  function auxiliaryLabel(section) {
    const kind = auxiliaryKind(section);
    if (kind === "lab") return "Lab";
    if (kind === "discussion") return "Discussion";
    if (kind === "tutorial") return "Tutorial";
    return "Recitation";
  }

  function evaluateSectionFit(section) {
    if (!section.meetings.length) {
      return {
        kind:"unknown",
        label:"Fit unknown",
        detail:"No meeting time is available."
      };
    }

    const outsideGrid = section.meetings.some(meeting =>
      meeting.start < START_MIN || meeting.end > END_MIN
    );

    const otherSelected = state.sections.filter(other =>
      other.key !== section.key && state.selected.has(other.key)
    );

    const conflictingSections = conflictingWith(section, otherSelected);

    if (conflictingSections.length) {
      const names = conflictingSections
        .map(other => `${other.subject} ${other.course}-${other.section}`)
        .join(", ");

      return {
        kind:"bad",
        label:"Does not fit",
        detail:`Conflicts with ${names}.`
      };
    }

    if (outsideGrid) {
      return {
        kind:"unknown",
        label:"Outside grid",
        detail:"Part of this section is outside 08:40–19:30."
      };
    }

    return {
      kind:"ok",
      label:"Fits",
      detail:"No conflict with the currently selected program."
    };
  }

  function conflictingWith(section, candidates) {
    return candidates.filter(candidate =>
      section.meetings.some(first =>
        candidate.meetings.some(second =>
          meetingsOverlap(first, second)
        )
      )
    );
  }

  function meetingsOverlap(first, second) {
    const sameDay = first.days.some(day => second.days.includes(day));
    return sameDay && first.start < second.end && second.start < first.end;
  }

  function renderSelectedSummary() {
    const selectedSections = state.sections.filter(section =>
      state.selected.has(section.key)
    );

    const excludedCount = selectedSections.filter(isLabOrRecitation).length;
    const mainSections = selectedSections.filter(section =>
      !isLabOrRecitation(section)
    );
    const uniqueCourses = new Map();

    mainSections.forEach(section => {
      const courseKey = `${section.subject}:${section.course}`;

      if (!uniqueCourses.has(courseKey)) {
        uniqueCourses.set(courseKey, {
          subject:section.subject,
          course:section.course,
          title:section.title,
          credits:numericCredits(section.credits),
          sections:new Set()
        });
      }

      const course = uniqueCourses.get(courseKey);

      if (section.section) course.sections.add(section.section);
      if (course.credits === null) {
        course.credits = numericCredits(section.credits);
      }
    });

    const courses = [...uniqueCourses.values()].sort((first, second) =>
      `${first.subject} ${first.course}`.localeCompare(
        `${second.subject} ${second.course}`,
        undefined,
        {numeric:true}
      )
    );

    const knownTotal = courses.reduce(
      (sum, course) => sum + (course.credits ?? 0),
      0
    );
    const unknownCount = courses.filter(course => course.credits === null).length;
    const totalText =
      `${formatCredits(knownTotal)} credits` +
      (unknownCount ? ` + ${unknownCount} unknown` : "");

    selectedSummaryLabel.textContent =
      `Selected courses (${courses.length}) · ${totalText}`;

    if (!courses.length) {
      selectedSummaryList.innerHTML =
        `<div class="selected-summary-empty">No main courses selected.` +
        `${excludedCount ? ` ${excludedCount} discussion/lab/recitation/tutorial selection(s) are excluded.` : ""}` +
        `</div>`;
      return;
    }

    selectedSummaryList.innerHTML =
      courses.map(course => {
        const sections = [...course.sections].sort((first, second) =>
          first.localeCompare(second, undefined, {numeric:true})
        );

        const courseKey = `${course.subject}:${course.course}`;

        return `<div class="selected-summary-item">
          <div>
            <div class="selected-summary-code">${esc(course.subject)} ${esc(course.course)}</div>
            <div class="selected-summary-name">${esc(course.title)}</div>
            ${sections.length
              ? `<div class="selected-summary-note">Section${sections.length > 1 ? "s" : ""}: ${esc(sections.join(", "))}</div>`
              : ""}
          </div>
          <div class="selected-summary-actions">
            <div class="selected-summary-credit">${esc(formatCredits(course.credits))} credits</div>
            <button
              type="button"
              class="remove-course-btn"
              data-remove-course="${esc(courseKey)}"
              title="Remove this course"
              aria-label="Remove ${esc(course.subject)} ${esc(course.course)}"
            >&times;</button>
          </div>
        </div>`;
      }).join("") +
      (excludedCount
        ? `<div class="selected-summary-note" style="padding:8px 0">` +
          `${excludedCount} selected discussion/lab/recitation/tutorial section(s) excluded from the course count and credit total.` +
          `</div>`
        : "");

    selectedSummaryList.querySelectorAll("[data-remove-course]").forEach(button => {
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        clearCourseSelection(button.dataset.removeCourse);
      });
    });
  }

  function renderSchedule() {
    const chosen = state.sections.filter(section =>
      state.selected.has(section.key)
    );
    const conflicts = findConflicts(chosen);

    if (!chosen.length) {
      scheduleWrap.innerHTML =
        `<div class="empty">Expand a course and select a section from the left.</div>`;
      conflictNote.className = "conflict-note";
      return;
    }

    if (conflicts.sectionKeys.size) {
      conflictNote.className = "conflict-note show";
      conflictNote.textContent =
        `${conflicts.sectionKeys.size} selected section(s) are involved in a time conflict. ` +
        `Conflicting blocks are outlined in red.`;
    } else {
      conflictNote.className = "conflict-note";
    }

    const gridHeight = minutesToPixels(END_MIN - START_MIN);

    let html = `<div class="schedule">
      <div class="time-head">Time</div>
      ${DAYS.map(day => `<div class="day-head">${day.name}</div>`).join("")}
      <div class="time-col" style="height:${gridHeight}px">
        ${timeLabels()}
        <div class="end-time-label">${formatMinutes(END_MIN)}</div>
      </div>`;

    DAYS.forEach(day => {
      html += `<div class="day-col" style="height:${gridHeight}px">`;

      chosen.forEach(section => {
        section.meetings.forEach((meeting, meetingIndex) => {
          if (!meeting.days.includes(day.code)) return;

          const visibleStart = Math.max(meeting.start, START_MIN);
          const visibleEnd = Math.min(meeting.end, END_MIN);

          if (visibleEnd <= START_MIN || visibleStart >= END_MIN) return;

          const top = minutesToPixels(visibleStart - START_MIN);
          const height = Math.max(
            24,
            minutesToPixels(visibleEnd - visibleStart)
          );
          const eventId = `${section.key}|${day.code}|${meetingIndex}`;
          const conflictClass = conflicts.eventIds.has(eventId)
            ? " conflict"
            : "";

          const parentCourse = courseForSection(section);
          const parentCourseKey = parentCourse?.key || `${section.subject}:${canonicalCourseNumber(section)}`;

          html += `<div
            class="event${conflictClass}"
            data-course-key="${esc(parentCourseKey)}"
            tabindex="0"
            role="button"
            style="top:${top}px;height:${height}px;background:${colorFor(`${section.subject}:${section.course}`)}"
            title="${esc(`${section.subject} ${section.course}-${section.section} · ${formatMinutes(meeting.start)}–${formatMinutes(meeting.end)} · Click to open course`)}"
          >
            <strong>${esc(section.subject)} ${esc(section.course)}-${esc(section.section)}</strong>
            ${esc(formatMinutes(meeting.start))}–${esc(formatMinutes(meeting.end))}
            ${meeting.location ? `<br>${esc(meeting.location)}` : ""}
            ${meeting.type ? `<br>${esc(meeting.type)}` : ""}
          </div>`;
        });
      });

      html += `</div>`;
    });

    html += `</div>`;
    scheduleWrap.innerHTML = html;

    scheduleWrap.querySelectorAll(".event[data-course-key]").forEach(eventBlock => {
      const openMatchingCourse = () => {
        openCourseInList(eventBlock.dataset.courseKey);
      };

      eventBlock.addEventListener("click", openMatchingCourse);
      eventBlock.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openMatchingCourse();
        }
      });
    });
  }

  function findConflicts(sections) {
    const eventIds = new Set();
    const sectionKeys = new Set();

    DAYS.forEach(day => {
      const events = [];

      sections.forEach(section => {
        section.meetings.forEach((meeting, meetingIndex) => {
          if (meeting.days.includes(day.code)) {
            events.push({
              section,
              meeting,
              id:`${section.key}|${day.code}|${meetingIndex}`
            });
          }
        });
      });

      for (let firstIndex = 0; firstIndex < events.length; firstIndex++) {
        for (
          let secondIndex = firstIndex + 1;
          secondIndex < events.length;
          secondIndex++
        ) {
          const first = events[firstIndex];
          const second = events[secondIndex];

          if (
            first.section.key !== second.section.key &&
            first.meeting.start < second.meeting.end &&
            second.meeting.start < first.meeting.end
          ) {
            eventIds.add(first.id);
            eventIds.add(second.id);
            sectionKeys.add(first.section.key);
            sectionKeys.add(second.section.key);
          }
        }
      }
    });

    return {eventIds, sectionKeys};
  }

  function timeLabels() {
    let html = "";
    let current = START_MIN;

    while (current < END_MIN) {
      const next = Math.min(current + 60, END_MIN);
      const height = minutesToPixels(next - current);

      html += `<div class="time-label" style="height:${height}px">${formatMinutes(current)}</div>`;
      current = next;
    }

    return html;
  }

  function minutesToPixels(minutes) {
    return (minutes / 60) * SLOT_HEIGHT;
  }

  function formatMinutes(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:` +
      `${String(minutes % 60).padStart(2, "0")}`;
  }

  function colorFor(key) {
    let hash = 0;

    for (let index = 0; index < key.length; index++) {
      hash = ((hash << 5) - hash) + key.charCodeAt(index);
    }

    const hue = Math.abs(hash) % 360;
    return `hsl(${hue} 78% 84%)`;
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
      "&":"&amp;",
      "<":"&lt;",
      ">":"&gt;",
      '"':"&quot;",
      "'":"&#39;"
    })[character]);
  }
  function commitInlineRename() {
  const slots = readSaveSlots();
  const slot = currentSlot(slots);

  if (!slot) {
    renameSlotInput.hidden = true;
    return;
  }

  const newName = sanitizeSlotName(
    renameSlotInput.value,
    slot.name
  );

  slot.name = newName;

  writeSaveSlots(slots);

  refreshSaveSlotUI(slot.id);

  setSaveStatus("Renamed");
}
renameSaveSlotBtn.addEventListener(
  "click",
  event => {
    event.preventDefault();
    event.stopPropagation();

    const slot = currentSlot();

    if (!slot) return;

    renameSlotInput.value = slot.name;
    renameSlotInput.hidden = false;
    renameSlotInput.disabled = false;

    renameSlotInput.focus();
    renameSlotInput.select();
  }
);
renameSlotInput.addEventListener(
  "keydown",
  event => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();

      commitInlineRename();

      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();

      renameSlotInput.hidden = true;
    }
  }
);
renameSlotInput.addEventListener(
  "blur",
  () => {
    if (!renameSlotInput.hidden) {
      commitInlineRename();
    }
  }
);
  loadCSVFromGitHub();
})();
