"use strict";
// The API accepts one state and season per request; selected filters expand into request combinations.
(function () {
	"use strict";
	const DOWNLOAD_TYPES = [
		"table_a",
		"table_b",
		"table_c",
		"table_d",
		"contingency_summary",
		"contingency_matrix",
	];
	const DOWNLOAD_TYPE_LABELS = {
		table_a: "Table A",
		table_b: "Table B",
		table_c: "Table C",
		table_d: "Table D",
		contingency_summary: "Contingency summary",
		contingency_matrix: "Contingency matrix",
	};
	const API_BASE = "/api/v1";
	const ALL_VALUE = "__all__";
	const SUPPORTED_STATES = ["NT", "QLD", "WA"];
	// Project scope: verification period 2016/17 to 2025/26.
	const FIRST_SEASON = "2016-17";
	const LAST_SEASON = "2025-26";
	const tableInstances = document.getElementById("tableInstances");
	const firstInstance =
		tableInstances === null || tableInstances === void 0
			? void 0
			: tableInstances.querySelector(".table-instance");
	const savedContext =
		JSON.parse(localStorage.getItem("cycloneVerification") || "null") || {};
	let staticDemoData = null;
	let disturbances = [];
	let states = [];
	let latestFiles = [];
	const filesByInstance = new Map();
	const combinedFilesByInstance = new Map();
	const downloadFiltersByInstance = new Map();
	const initializedInstances = new WeakSet();
	if (!tableInstances || !firstInstance) return;
	function byId(id) {
		const element = document.getElementById(id);
		if (!element) throw new Error(`Missing page element: ${id}`);
		return element;
	}
	function status(message, isError = false) {
		const element = byId("uploadStatus");
		element.textContent = message;
		element.classList.toggle("error", isError);
	}
	function updateUploadProgress(phase, detail, percentage) {
		const container = byId("uploadProgress");
		const label = byId("uploadPhase");
		const progress = byId("uploadProgressBar");
		container.hidden = false;
		label.textContent = phase;
		status(detail);
		if (percentage === undefined) {
			progress.style.width = "35%";
			progress.removeAttribute("aria-valuenow");
			progress.setAttribute("aria-valuetext", "Processing");
			progress.classList.add(
				"progress-bar-striped",
				"progress-bar-animated",
			);
			progress.classList.add("progress-bar-indeterminate");
		} else {
			progress.style.width = `${percentage}%`;
			progress.setAttribute("aria-valuenow", String(percentage));
			progress.removeAttribute("aria-valuetext");
			progress.classList.remove("progress-bar-indeterminate");
			progress.classList.toggle("progress-bar-striped", percentage < 100);
			progress.classList.toggle(
				"progress-bar-animated",
				percentage < 100,
			);
		}
	}
	function uploadFile(file, endpoint, description) {
		return new Promise((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			const form = new FormData();
			if (file) form.append("file", file);
			xhr.open("POST", `${API_BASE}/datasets/${endpoint}`);
			xhr.responseType = "json";
			xhr.upload.addEventListener("progress", (event) => {
				if (!file) return;
				if (!event.lengthComputable) {
					updateUploadProgress(
						"Uploading file",
						`${file.name} — ${formatBytes(event.loaded)} sent.`,
					);
					return;
				}
				const percent = Math.min(
					100,
					Math.round((event.loaded / event.total) * 100),
				);
				updateUploadProgress(
					"Uploading file",
					`${file.name} — ${formatBytes(event.loaded)} of ${formatBytes(event.total)} transferred.`,
					percent,
				);
			});
			xhr.upload.addEventListener("load", () => {
				if (!file) return;
				updateUploadProgress(
					file ? "Processing on server" : "Fetching from BOM",
					file
						? `${file.name} uploaded. The server is validating and processing the ${description}; this may take a little while.`
						: `Request accepted. The server is downloading and processing the ${description}; this may take a little while.`,
				);
			});
			xhr.addEventListener("load", () => {
				const payload = xhr.response;
				if (xhr.status < 200 || xhr.status >= 300) {
					reject(
						new Error(
							(payload === null || payload === void 0
								? void 0
								: payload.detail) ||
								`Upload failed (HTTP ${xhr.status}).`,
						),
					);
					return;
				}
				if (
					!(payload === null || payload === void 0
						? void 0
						: payload.job_id)
				) {
					reject(
						new Error(
							"The backend accepted the file but did not return a processing job ID.",
						),
					);
					return;
				}
				void waitForUploadJob(
					payload.job_id,
					(file === null || file === void 0 ? void 0 : file.name) ||
						"BOM best-track data",
					description,
				).then(resolve, reject);
			});
			xhr.addEventListener("error", () =>
				reject(
					new Error(
						"Network error while uploading. Check your connection and try again.",
					),
				),
			);
			xhr.addEventListener("abort", () =>
				reject(new Error("Upload was cancelled.")),
			);
			xhr.send(file ? form : null);
		});
	}
	function formatBytes(bytes) {
		if (bytes < 1024) return `${bytes} B`;
		const units = ["KB", "MB", "GB"];
		let size = bytes / 1024;
		let unit = units[0];
		for (let index = 1; size >= 1024 && index < units.length; index += 1) {
			size /= 1024;
			unit = units[index];
		}
		return `${size.toFixed(1)} ${unit}`;
	}
	function appendBackendMessages(messages) {
		const log = byId("uploadBackendMessages");
		messages.forEach((message) => {
			const line = document.createElement("li");
			line.textContent = message || " ";
			log.appendChild(line);
		});
		log.scrollTop = log.scrollHeight;
	}
	async function waitForUploadJob(jobId, filename, description) {
		var _a;
		let offset = 0;
		let refreshStage = null;
		const deadline = Date.now() + 30 * 60 * 1000;
		while (Date.now() < deadline) {
			let job;
			try {
				job = await requestJson(
					`/datasets/jobs/${encodeURIComponent(jobId)}?since=${offset}`,
				);
			} catch (error) {
				const requestError = error;
				if (requestError.status === 404) {
					throw new Error(
						"The upload job is no longer available. The server may have restarted; please upload the file again.",
					);
				}
				throw error;
			}
			appendBackendMessages(job.messages);
			offset = job.next;
			for (const message of job.messages) {
				const stage = uploadProgressStage(message, description);
				if (stage) refreshStage = stage;
			}
			if (job.status === "completed") {
				const interpolationError =
					(_a = job.result) === null || _a === void 0
						? void 0
						: _a.interpolation_error;
				updateUploadProgress(
					description.toLowerCase().includes("bom")
						? "Step 5 of 5 · Complete"
						: interpolationError
							? "Upload complete with warning"
							: "Step 5 of 5 · Complete",
					interpolationError
						? `${filename}: uploaded successfully, but interpolation was skipped: ${interpolationError}`
						: `${filename}: ${description} processing completed successfully.`,
					100,
				);
				return;
			}
			if (job.status === "failed")
				throw new Error(
					job.error || `${description} processing failed.`,
				);
			const latestMessage =
				job.messages[job.messages.length - 1] ||
				`${filename}: waiting for backend pipeline messages.`;
			if (refreshStage) {
				updateUploadProgress(
					refreshStage.label,
					latestMessage,
					refreshStage.percentage,
				);
			} else {
				updateUploadProgress(
					job.status === "queued"
						? "Waiting for backend"
						: "Backend processing",
					latestMessage,
				);
			}
			await new Promise((resolve) => window.setTimeout(resolve, 650));
		}
		throw new Error(
			"The upload job exceeded the 30-minute polling limit. Check the backend logs and try again.",
		);
	}
	async function waitForContingencyJob(
		instance,
		jobId,
		requestNumber,
		requestCount,
	) {
		let offset = 0;
		const deadline = Date.now() + 30 * 60 * 1000;
		while (Date.now() < deadline) {
			let job;
			try {
				job = await requestJson(
					`/contingency-tables/jobs/${encodeURIComponent(jobId)}?since=${offset}`,
				);
			} catch (error) {
				const requestError = error;
				if (requestError.status === 404) {
					throw new Error(
						"The generation job is no longer available. The server may have restarted; please run it again.",
					);
				}
				throw error;
			}
			offset = job.next;
			if (job.status === "completed") {
				if (!job.result)
					throw new Error(
						"The generation job completed without returning table results.",
					);
				return job.result;
			}
			if (job.status === "failed")
				throw new Error(
					job.error || "Contingency-table generation failed.",
				);
			const latestMessage =
				job.messages[job.messages.length - 1] ||
				"Starting table generation…";
			instanceStatus(
				instance,
				`Generating request ${requestNumber} of ${requestCount} (${job.status}) — ${latestMessage}`,
			);
			await new Promise((resolve) => window.setTimeout(resolve, 1000));
		}
		throw new Error(
			"The generation job exceeded the 30-minute polling limit. Check the backend logs and try again.",
		);
	}
	function uploadProgressStage(message, description) {
		const normalized = message.toLowerCase();
		if (description.toLowerCase().includes("bom")) {
			if (normalized.startsWith("starting bom best-track refresh")) {
				return {
					label: "Step 1 of 5 · Preparing refresh",
					percentage: 10,
				};
			}
			if (
				normalized.startsWith("downloading current bom best-track csv")
			) {
				return {
					label: "Step 2 of 5 · Downloading best-track data from BOM",
					percentage: 25,
				};
			}
			if (normalized.startsWith("downloaded ")) {
				return {
					label: "Step 2 of 5 · Downloading best-track data from BOM",
					percentage: 40,
				};
			}
			if (normalized.startsWith("validating downloaded best-track csv")) {
				return {
					label: "Step 3 of 5 · Validating the downloaded CSV",
					percentage: 50,
				};
			}
			if (
				normalized.startsWith(
					"=== database ingest: best-track observations ===",
				)
			) {
				return {
					label: "Step 4 of 5 · Importing best-track observations",
					percentage: 65,
				};
			}
			if (normalized.startsWith("database best-track ingest:")) {
				return {
					label: "Step 4 of 5 · Best-track observations imported",
					percentage: 75,
				};
			}
			if (normalized.startsWith("=== database interpolation ===")) {
				return {
					label: "Step 5 of 5 · Interpolating track positions and wind radii",
					percentage: 85,
				};
			}
			if (normalized.startsWith("database interpolation:")) {
				return {
					label: "Step 5 of 5 · Interpolated track saved",
					percentage: 95,
				};
			}
			return null;
		}
		if (normalized.startsWith("step 1 of 5"))
			return {
				label: "Step 1 of 5 · Extracting GML archive",
				percentage: 20,
			};
		if (normalized.startsWith("extracted "))
			return {
				label: "Step 2 of 5 · Checking extracted GML files",
				percentage: 30,
			};
		if (normalized.startsWith("step 3 of 5"))
			return {
				label: "Step 3 of 5 · Generating viewer datasets",
				percentage: 45,
			};
		if (normalized.startsWith("converting gml bulletins"))
			return {
				label: "Step 3 of 5 · Converting GML to JSON and GeoJSON",
				percentage: 55,
			};
		if (normalized.startsWith("static viewer datasets generated"))
			return {
				label: "Step 4 of 5 · Loading bulletins into the database",
				percentage: 75,
			};
		if (normalized.startsWith("step 4 of 5"))
			return {
				label: "Step 4 of 5 · Loading bulletins into the database",
				percentage: 80,
			};
		if (normalized.startsWith("database gml ingest:"))
			return { label: "Step 5 of 5 · Saving complete", percentage: 95 };
		return null;
	}
	async function requestJson(path, init) {
		const response = await fetch(`${API_BASE}${path}`, init);
		const payload = await response.json().catch(() => null);
		if (!response.ok) {
			const detail =
				typeof payload === "object" &&
				payload !== null &&
				"detail" in payload
					? String(payload.detail)
					: `HTTP ${response.status}`;
			const error = new Error(detail);
			error.status = response.status;
			throw error;
		}
		return payload;
	}
	async function loadDisturbances() {
		const result = [];
		let offset = 0;
		const limit = 500;
		while (true) {
			const page = await requestJson(
				`/disturbances?has_watch_or_warning=true&limit=${limit}&offset=${offset}`,
			);
			result.push(...page.items);
			offset += page.items.length;
			if (offset >= page.total || page.items.length === 0) return result;
		}
	}
	async function loadFilterOptions() {
		const staticConfigResponse = await fetch("static-demo.json");
		if (staticConfigResponse.ok) {
			const config = await staticConfigResponse.json();
			if (config.enabled) {
				if (!config.verificationData)
					throw new Error(
						"static-demo.json is missing verificationData.",
					);
				const response = await fetch(config.verificationData);
				if (!response.ok)
					throw new Error(
						`Could not load static verification data (HTTP ${response.status}).`,
					);
				const payload = await response.json();
				if (
					payload.schema_version !== 1 ||
					!Array.isArray(payload.disturbances)
				)
					throw new Error(
						"Static verification data has an unsupported format.",
					);
				staticDemoData = payload;
				disturbances = payload.disturbances.map((row) => ({
					disturbance_id: row.disturbance_id,
					name: row.name,
					region: null,
					season: row.season,
					has_best_track: row.has_best_track,
					observation_count: 0,
				}));
				states = payload.states;
				document
					.querySelectorAll(".table-instance")
					.forEach(populateInstanceFilters);
				byId("uploadGmlBtn").hidden = true;
				byId("gmlUploadInput").hidden = true;
				byId("refreshBestTrackBtn").hidden = true;
				byId("uploadProgress").hidden = true;
				status(
					`Static demo data loaded for ${payload.seasons.join(", ")}.`,
				);
				return;
			}
		}
		const [disturbanceRows, townRows] = await Promise.all([
			loadDisturbances(),
			requestJson("/towns"),
		]);
		disturbances = disturbanceRows.filter(
			(row) =>
				Boolean(row.season) &&
				row.season >= FIRST_SEASON &&
				row.season <= LAST_SEASON,
		);
		states = [
			...new Set([
				...SUPPORTED_STATES,
				...townRows.map((town) => town.state).filter(Boolean),
			]),
		].sort((a, b) => {
			const rank = (state) => {
				const index = SUPPORTED_STATES.indexOf(state);
				return index < 0 ? SUPPORTED_STATES.length : index;
			};
			return rank(a) - rank(b) || a.localeCompare(b);
		});
		document
			.querySelectorAll(".table-instance")
			.forEach(populateInstanceFilters);
	}
	async function upload(file, endpoint, description) {
		byId("uploadBackendMessages").replaceChildren();
		updateUploadProgress(
			file
				? "Preparing upload"
				: "Step 1 of 5 · Requesting BOM best track",
			file
				? `${file.name} · ${formatBytes(file.size)} · ${description}`
				: description,
			file ? 0 : 10,
		);
		await uploadFile(file, endpoint, description);
		updateUploadProgress(
			"Refreshing cyclone and state filters",
			`${description} processed. Updating available filter options…`,
		);
		await loadFilterOptions();
		const sourceName =
			(file === null || file === void 0 ? void 0 : file.name) ||
			"BOM best-track data";
		updateUploadProgress(
			"Complete",
			`${sourceName} processed, and filter options refreshed.`,
			100,
		);
	}
	function wireUpload(inputId, buttonId, endpoint, description) {
		const input = byId(inputId);
		const button = byId(buttonId);
		button.addEventListener("click", () => input.click());
		input.addEventListener("change", async () => {
			var _a;
			const file =
				(_a = input.files) === null || _a === void 0 ? void 0 : _a[0];
			if (!file) return;
			const otherButton = byId("refreshBestTrackBtn");
			button.disabled = true;
			otherButton.disabled = true;
			try {
				await upload(file, endpoint, description);
			} catch (error) {
				updateUploadProgress(
					"Upload failed",
					`${description} upload failed: ${error.message}`,
					0,
				);
				byId("uploadStatus").classList.add("error");
			} finally {
				input.value = "";
				button.disabled = false;
				otherButton.disabled = false;
			}
		});
	}
	function selected(select) {
		return Array.from(select.selectedOptions)
			.map((option) => option.value)
			.filter((value) => value !== ALL_VALUE);
	}
	const selectStates = new WeakMap();
	// Selected options always stay visible so searching never drops a selection.
	function renderSelect(select) {
		const state = selectStates.get(select);
		if (!state) return;
		const query = state.query.trim().toLowerCase();
		const visible = state.options.filter(
			(option) =>
				option.value === ALL_VALUE ||
				state.selected.has(option.value) ||
				!query ||
				option.label.toLowerCase().includes(query),
		);
		select.replaceChildren(
			...visible.map(({ value, label }) => {
				const option = new Option(label, value);
				option.selected = state.selected.has(value);
				return option;
			}),
		);
	}
	// "All" is exclusive: picking it clears the rest, picking anything else clears it.
	function applySelection(select, next, added) {
		const state = selectStates.get(select);
		if (!state) return;
		if (next.has(ALL_VALUE) && next.size > 1) {
			if (added.includes(ALL_VALUE)) {
				next.clear();
				next.add(ALL_VALUE);
			} else next.delete(ALL_VALUE);
		}
		if (next.size === 0) next.add(ALL_VALUE);
		state.selected = next;
		renderSelect(select);
	}
	function wireMultiSelect(select, searchInput) {
		// Keyboard selection still goes through the native change event.
		select.addEventListener("change", () => {
			const state = selectStates.get(select);
			if (!state) return;
			const current = new Set(
				Array.from(select.selectedOptions).map(
					(option) => option.value,
				),
			);
			const added = [...current].filter(
				(value) => !state.selected.has(value),
			);
			applySelection(select, current, added);
		});
		searchInput === null || searchInput === void 0
			? void 0
			: searchInput.addEventListener("input", () => {
					const state = selectStates.get(select);
					if (!state) return;
					state.query = searchInput.value;
					renderSelect(select);
				});
	}
	function populateSelect(select, options, defaults) {
		const available = new Set(options.map((option) => option.value));
		const chosen = defaults.filter((value) => available.has(value));
		if (!chosen.length) chosen.push(ALL_VALUE);
		selectStates.set(select, {
			options,
			selected: new Set(chosen),
			query: "",
		});
		renderSelect(select);
	}
	function populateInstanceFilters(instance) {
		const cycloneSelect = instance.querySelector(".cyclone-select");
		const stateSelect = instance.querySelector(".state-select");
		const seasonSelect = instance.querySelector(".season-select");
		if (!cycloneSelect || !stateSelect || !seasonSelect) return;
		const cycloneOptions = disturbances
			.slice()
			.sort((a, b) => a.disturbance_id.localeCompare(b.disturbance_id))
			.map((row) => ({
				value: row.disturbance_id,
				label: `${row.name || row.disturbance_id} — ${row.disturbance_id}`,
			}));
		populateSelect(
			cycloneSelect,
			[
				{ value: ALL_VALUE, label: "Any cyclone (select a season)" },
				...cycloneOptions,
			],
			instance === firstInstance && savedContext.distId
				? [savedContext.distId]
				: [ALL_VALUE],
		);
		populateSelect(
			stateSelect,
			[
				{ value: ALL_VALUE, label: "All states" },
				...states.map((value) => ({ value, label: value })),
			],
			[ALL_VALUE],
		);
		const seasons = [
			...new Set(
				disturbances
					.map((row) => row.season)
					.filter((value) => Boolean(value)),
			),
		]
			.sort()
			.reverse();
		populateSelect(
			seasonSelect,
			[
				{ value: ALL_VALUE, label: "All seasons" },
				...seasons.map((value) => ({ value, label: value })),
			],
			instance === firstInstance && savedContext.season
				? [savedContext.season]
				: [ALL_VALUE],
		);
		instance.querySelectorAll(".cyclone-search").forEach((input) => {
			input.value = "";
		});
		updateContext();
		updateBestTrackWarning(instance);
	}
	function updateBestTrackWarning(instance) {
		const warning = instance.querySelector(".best-track-warning");
		const cycloneSelect = instance.querySelector(".cyclone-select");
		const seasonSelect = instance.querySelector(".season-select");
		if (!warning || !cycloneSelect || !seasonSelect) return;
		const selectedIds = selected(cycloneSelect);
		const selectedSeasons = selected(seasonSelect);
		const missingIds = disturbances
			.filter((disturbance) => {
				var _a, _b;
				const isSelected =
					selectedIds.length > 0
						? selectedIds.includes(disturbance.disturbance_id) &&
							(selectedSeasons.length === 0 ||
								selectedSeasons.includes(
									(_a = disturbance.season) !== null &&
										_a !== void 0
										? _a
										: "",
								))
						: selectedSeasons.length > 0 &&
							selectedSeasons.includes(
								(_b = disturbance.season) !== null &&
									_b !== void 0
									? _b
									: "",
							);
				return isSelected && !disturbance.has_best_track;
			})
			.map((disturbance) => disturbance.disturbance_id);
		if (missingIds.length === 0) {
			warning.hidden = true;
			warning.textContent = "";
			return;
		}
		warning.textContent =
			`No best-track data available for: ${missingIds.join(", ")}. ` +
			"Observed gales are assumed absent for verification.";
		warning.hidden = false;
	}
	function updateContext() {
		const context = byId("context");
		const descriptions = Array.from(
			tableInstances.querySelectorAll(".table-instance"),
		).map((instance) => {
			const ids = selected(instance.querySelector(".cyclone-select"));
			const stateValues = selected(
				instance.querySelector(".state-select"),
			);
			const seasons = selected(instance.querySelector(".season-select"));
			const baseTimes = Array.from(
				instance.querySelectorAll(".base-time-hour:checked"),
			).map((input) => `${input.value.padStart(2, "0")}:00`);
			return `${ids.length ? `${ids.length} cyclone(s)` : "season-based selection"}; ${stateValues.length ? stateValues.join(", ") : "all states"}; ${seasons.length ? seasons.join(", ") : "all seasons"}; base times ${baseTimes.join(", ") || "none"} UTC`;
		});
		context.textContent = `Contingency table filters: ${descriptions.join(" | ")}${savedContext.bulletin ? `; visualizer bulletin ${savedContext.bulletin}` : ""}.`;
	}
	function instanceStatus(instance, message, isError = false) {
		const output = instance.querySelector(".instance-status");
		if (output) {
			output.textContent = message;
			output.classList.toggle("error", isError);
		}
	}
	function resetPanel(instance, panelSelector, label) {
		const panel = instance.querySelector(panelSelector);
		if (!panel) return null;
		panel.replaceChildren();
		const heading = document.createElement("p");
		heading.className = "layer-note";
		heading.textContent = label;
		panel.appendChild(heading);
		return panel;
	}
	function restorePanelPlaceholders(instance) {
		const number = instance.dataset.instance || "1";
		resetPanel(
			instance,
			`#panel-area-${number}`,
			"Generate tables to load Table A from the API.",
		);
		["track", "wind", "warning"].forEach((panel) => {
			resetPanel(
				instance,
				`#panel-${panel}-${number}`,
				`Generate tables to load Table ${panel.toUpperCase()} from the API.`,
			);
		});
		resetPanel(
			instance,
			`#panel-summary-${number}`,
			"Generate tables to load the combined contingency matrix and skill scores.",
		);
	}
	function csvRows(text) {
		const rows = [];
		let row = [];
		let cell = "";
		let quoted = false;
		for (let i = 0; i < text.length; i += 1) {
			const char = text[i];
			if (char === '"' && quoted && text[i + 1] === '"') {
				cell += '"';
				i += 1;
			} else if (char === '"') quoted = !quoted;
			else if (char === "," && !quoted) {
				row.push(cell);
				cell = "";
			} else if ((char === "\n" || char === "\r") && !quoted) {
				if (char === "\r" && text[i + 1] === "\n") i += 1;
				row.push(cell);
				cell = "";
				if (row.some((value) => value.length)) rows.push(row);
				row = [];
			} else cell += char;
		}
		if (cell.length || row.length) {
			row.push(cell);
			rows.push(row);
		}
		return rows;
	}
	function combineCsvTexts(texts) {
		const parsedFiles = texts
			.map(csvRows)
			.filter((rows) => rows.length > 0);
		if (!parsedFiles.length) return "";
		const headers = parsedFiles[0][0];
		const dataRows = parsedFiles.flatMap((rows) => {
			const header = rows[0];
			if (
				header.length !== headers.length ||
				header.some((value, index) => value !== headers[index])
			) {
				throw new Error(
					"Generated CSV files for this table have different columns and cannot be combined.",
				);
			}
			return rows.slice(1);
		});
		return [headers, ...dataRows]
			.map((row) =>
				row
					.map((value) =>
						/[",\r\n]/.test(value)
							? `"${value.replace(/"/g, '""')}"`
							: value,
					)
					.join(","),
			)
			.join("\r\n");
	}
	function renderCsv(panel, texts) {
		const combined = combineCsvTexts(texts);
		const rows = csvRows(combined);
		if (!rows.length) return;
		const table = document.createElement("table");
		table.className = "contingency-table api-result-table";
		const caption = document.createElement("caption");
		const sourceCount = texts.filter(
			(text) => csvRows(text).length > 0,
		).length;
		caption.textContent = `Combined rows from ${sourceCount} generated CSV file${sourceCount === 1 ? "" : "s"}`;
		table.appendChild(caption);
		const thead = document.createElement("thead");
		const headRow = document.createElement("tr");
		rows[0].forEach((value) => {
			const th = document.createElement("th");
			th.scope = "col";
			th.textContent = value;
			headRow.appendChild(th);
		});
		thead.appendChild(headRow);
		table.appendChild(thead);
		const body = document.createElement("tbody");
		const timeColumns = rows[0]
			.map((header, index) => (/\btime\b/i.test(header) ? index : -1))
			.filter((index) => index >= 0);
		const distanceColumns = rows[0]
			.map((header, index) => (/\bdistance\b/i.test(header) ? index : -1))
			.filter((index) => index >= 0);
		rows.slice(1).forEach((values) => {
			const tr = document.createElement("tr");
			values.forEach((value, index) => {
				const cell = document.createElement(index === 0 ? "th" : "td");
				if (index === 0) cell.scope = "row";
				const formatTime = window.formatCycloneTime;
				const numericDistance =
					distanceColumns.includes(index) && value.trim() !== ""
						? Number(value)
						: Number.NaN;
				cell.textContent = timeColumns.includes(index)
					? formatTime(value)
					: Number.isFinite(numericDistance)
						? String(Math.round(numericDistance))
						: value;
				tr.appendChild(cell);
			});
			body.appendChild(tr);
		});
		table.appendChild(body);
		panel.appendChild(table);
	}
	function formatPercent(numerator, denominator) {
		return denominator
			? `${((numerator / denominator) * 100).toFixed(1)}%`
			: "—";
	}
	function renderSummary(panel, stats) {
		const hit = stats.hit;
		const falseAlarm = stats.false_alarm;
		const miss = stats.miss;
		const correctNegative = stats.correct_negative;
		const precision = hit + falseAlarm ? hit / (hit + falseAlarm) : 0;
		const recall = hit + miss ? hit / (hit + miss) : 0;
		const items = [
			["Accuracy", formatPercent(hit + correctNegative, stats.total)],
			["Precision", formatPercent(hit, hit + falseAlarm)],
			["Recall", formatPercent(hit, hit + miss)],
			[
				"F1 score",
				precision + recall
					? `${(((2 * precision * recall) / (precision + recall)) * 100).toFixed(1)}%`
					: "—",
			],
			["FAR", formatPercent(falseAlarm, hit + falseAlarm)],
			["CSI", formatPercent(hit, hit + falseAlarm + miss)],
			[
				"Bias",
				hit + miss
					? ((hit + falseAlarm) / (hit + miss)).toFixed(2)
					: "—",
			],
		];
		const metrics = document.createElement("div");
		metrics.className = "metrics";
		items.forEach(([label, value]) => {
			const span = document.createElement("span");
			span.append(`${label} `);
			const strong = document.createElement("b");
			strong.textContent = value;
			span.appendChild(strong);
			metrics.appendChild(span);
		});
		const table = document.createElement("table");
		table.className = "contingency-table";
		table.innerHTML =
			'<caption>Combined contingency matrix</caption><thead><tr><th scope="col">Forecast</th><th scope="col">Observed: Yes</th><th scope="col">Observed: No</th><th scope="col">Total</th></tr></thead>';
		const body = document.createElement("tbody");
		const matrixRows = [
			["Yes", hit, falseAlarm, hit + falseAlarm],
			["No", miss, correctNegative, miss + correctNegative],
			["Total", hit + miss, falseAlarm + correctNegative, stats.total],
		];
		matrixRows.forEach((values) => {
			const tr = document.createElement("tr");
			values.forEach((value, index) => {
				const cell = document.createElement(index === 0 ? "th" : "td");
				if (index === 0) cell.scope = "row";
				cell.textContent = String(value);
				tr.appendChild(cell);
			});
			body.appendChild(tr);
		});
		table.appendChild(body);
		panel.append(table, metrics);
	}
	function isCurrentRunFile(name, ids, baseTimeHours) {
		const identifierMatches =
			name.startsWith("combined_") ||
			ids.some((id) => name.startsWith(`${id}_`));
		const baseTimeTag = `base-times-${baseTimeHours
			.slice()
			.sort((a, b) => a - b)
			.map((hour) => String(hour).padStart(2, "0"))
			.join("-")}`;
		return identifierMatches && name.includes(baseTimeTag);
	}
	async function downloadFile(filename) {
		const response = await fetch(
			`${API_BASE}/contingency-tables/files/${encodeURIComponent(filename)}`,
		);
		if (!response.ok)
			throw new Error(
				`Could not download ${filename} (HTTP ${response.status})`,
			);
		const blob = await response.blob();
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = filename;
		anchor.click();
		URL.revokeObjectURL(url);
	}
	function downloadCsvContent(filename, content) {
		const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = filename;
		anchor.click();
		URL.revokeObjectURL(url);
	}
	function downloadTypeForFilename(filename) {
		for (const type of ["table_a", "table_b", "table_c", "table_d"]) {
			if (
				filename.endsWith(`_${type}.csv`) ||
				filename.startsWith(`combined_${type}_`)
			)
				return type;
		}
		if (filename.endsWith("_contingency_summary.csv"))
			return "contingency_summary";
		if (filename.endsWith("_contingency_matrix.csv"))
			return "contingency_matrix";
		return null;
	}
	function normalizeDownloadSearchText(value) {
		return value.toLowerCase().replace(/[^a-z0-9]/g, "");
	}
	async function showRunFiles(instance, files, ids, stats, baseTimeHours) {
		var _a, _b;
		const candidates = Object.keys(files).filter((name) =>
			isCurrentRunFile(name, ids, baseTimeHours),
		);
		const dates = candidates
			.map((name) => {
				var _a;
				return (
					((_a = name.match(/date-(\d{8})/)) === null || _a === void 0
						? void 0
						: _a[1]) || ""
				);
			})
			.sort();
		const latestDate = dates[dates.length - 1] || "";
		latestFiles = candidates.filter(
			(name) => !latestDate || name.includes(`date-${latestDate}`),
		);
		const instanceKey = instance.dataset.instance || "1";
		filesByInstance.set(instanceKey, latestFiles);
		const combinedDownloads = [];
		const panelMap = {
			table_a: "#panel-area-1",
			table_b: "#panel-track-1",
			table_c: "#panel-wind-1",
			table_d: "#panel-warning-1",
		};
		for (const [suffix, baseSelector] of Object.entries(panelMap)) {
			const panel = resetPanel(
				instance,
				baseSelector.replace(/-1$/, `-${instance.dataset.instance}`),
				`No ${suffix.replace("table_", "Table ").toUpperCase()} CSV returned for this selection.`,
			);
			const matchingFiles = latestFiles.filter(
				(name) =>
					!name.startsWith("combined_") &&
					name.endsWith(`_${suffix}.csv`),
			);
			if (panel && matchingFiles.length) {
				try {
					const texts = await Promise.all(
						matchingFiles.map(async (file) => {
							const response = await fetch(
								`${API_BASE}/contingency-tables/files/${encodeURIComponent(file)}`,
							);
							if (!response.ok)
								throw new Error(
									`Could not load ${file} (HTTP ${response.status})`,
								);
							return response.text();
						}),
					);
					if (
						matchingFiles.length > 1 &&
						["table_a", "table_b", "table_c"].includes(suffix)
					) {
						combinedDownloads.push({
							filename: `combined_${suffix}_${latestDate}.csv`,
							content: combineCsvTexts(texts),
						});
					}
					(_a = panel.querySelector(".layer-note")) === null ||
					_a === void 0
						? void 0
						: _a.remove();
					renderCsv(panel, texts);
				} catch (error) {
					instanceStatus(instance, error.message, true);
				}
			}
		}
		combinedFilesByInstance.set(instanceKey, combinedDownloads);
		const matrixPanel = resetPanel(
			instance,
			`#panel-summary-${instance.dataset.instance}`,
			"Summary for generated contingency tables.",
		);
		if (matrixPanel) renderSummary(matrixPanel, stats);
		const downloadBox = document.createElement("div");
		downloadBox.className = "results-downloads";
		const title = document.createElement("h3");
		title.textContent = "Download generated CSV files";
		downloadBox.appendChild(title);
		const helper = document.createElement("p");
		helper.className = "download-filter-hint";
		helper.textContent =
			"Filter this list; the Download contingency tables button above still downloads every file.";
		downloadBox.appendChild(helper);
		const filterState =
			(_b = downloadFiltersByInstance.get(instanceKey)) !== null &&
			_b !== void 0
				? _b
				: {
						query: "",
						types: new Set(DOWNLOAD_TYPES),
					};
		downloadFiltersByInstance.set(instanceKey, filterState);
		const entries = latestFiles.flatMap((filename) => {
			const type = downloadTypeForFilename(filename);
			return type
				? [{ filename, type, download: () => downloadFile(filename) }]
				: [];
		});
		combinedDownloads.forEach(({ filename, content }) => {
			const type = downloadTypeForFilename(filename);
			if (type)
				entries.push({
					filename,
					type,
					download: () => downloadCsvContent(filename, content),
				});
		});
		const search = document.createElement("input");
		search.type = "search";
		search.className = "download-search";
		search.placeholder = "Search generated filenames…";
		search.setAttribute(
			"aria-label",
			"Filter generated CSV files by filename",
		);
		search.value = filterState.query;
		downloadBox.appendChild(search);
		const typeFilters = document.createElement("fieldset");
		typeFilters.className = "download-type-filters";
		const typeLegend = document.createElement("legend");
		typeLegend.textContent = "File types";
		typeFilters.appendChild(typeLegend);
		DOWNLOAD_TYPES.forEach((type) => {
			const label = document.createElement("label");
			const checkbox = document.createElement("input");
			checkbox.type = "checkbox";
			checkbox.checked = filterState.types.has(type);
			checkbox.addEventListener("change", () => {
				if (checkbox.checked) filterState.types.add(type);
				else filterState.types.delete(type);
				renderFilteredDownloads();
			});
			label.append(checkbox, ` ${DOWNLOAD_TYPE_LABELS[type]}`);
			typeFilters.appendChild(label);
		});
		downloadBox.appendChild(typeFilters);
		const list = document.createElement("ul");
		const resultCount = document.createElement("p");
		resultCount.className = "download-filter-hint";
		downloadBox.append(list, resultCount);
		function renderFilteredDownloads() {
			filterState.query = search.value;
			const query = normalizeDownloadSearchText(filterState.query);
			const visible = entries.filter(
				(entry) =>
					filterState.types.has(entry.type) &&
					normalizeDownloadSearchText(entry.filename).includes(query),
			);
			list.replaceChildren();
			visible.forEach((entry) => {
				const li = document.createElement("li");
				const button = document.createElement("button");
				button.type = "button";
				button.textContent = `Download ${entry.filename}`;
				button.addEventListener("click", async () => {
					button.disabled = true;
					try {
						await entry.download();
					} catch (error) {
						instanceStatus(instance, error.message, true);
					} finally {
						button.disabled = false;
					}
				});
				li.appendChild(button);
				list.appendChild(li);
			});
			resultCount.textContent = visible.length
				? `Showing ${visible.length} of ${entries.length} file(s).`
				: entries.length
					? "No files match the current filter."
					: "No CSV files returned for the current date.";
		}
		search.addEventListener("input", renderFilteredDownloads);
		renderFilteredDownloads();
		const target = matrixPanel || instance;
		target.appendChild(downloadBox);
	}
	function staticSeason(baseTime) {
		const date = new Date(baseTime);
		const startYear =
			date.getUTCMonth() >= 6
				? date.getUTCFullYear()
				: date.getUTCFullYear() - 1;
		return `${startYear}-${String(startYear + 1).slice(-2)}`;
	}
	function staticCsv(columns, rows) {
		const quote = (value) => {
			const text = value === null ? "" : String(value);
			return /[",\r\n]/.test(text)
				? `"${text.replace(/"/g, '""')}"`
				: text;
		};
		return [
			columns,
			...rows.map((row) =>
				columns.map((key) => {
					var _a;
					return (_a = row[key]) !== null && _a !== void 0
						? _a
						: null;
				}),
			),
		]
			.map((row) => row.map(quote).join(","))
			.join("\r\n");
	}
	function showStaticResults(
		instance,
		tableA,
		tableB,
		tableC,
		tableD,
		stats,
	) {
		var _a;
		const number = instance.dataset.instance || "1";
		const tables = [
			{
				key: "table_a",
				panel: `#panel-area-${number}`,
				label: "Table A",
				columns: [
					"Disturbance ID",
					"Base time",
					"Location",
					"Distance to watch",
					"Distance to warning",
					"Watch",
					"Warning",
				],
				rows: tableA,
			},
			{
				key: "table_b",
				panel: `#panel-track-${number}`,
				label: "Table B",
				columns: [
					"Disturbance ID",
					"Location",
					"Time",
					"Analysis Uncertainty",
					"Distance to gale",
					"Distance to storm",
					"Distance to hurricane",
				],
				rows: tableB,
			},
			{
				key: "table_c",
				panel: `#panel-wind-${number}`,
				label: "Table C",
				columns: [
					"Disturbance ID",
					"Base time",
					"Location",
					"Observed",
				],
				rows: tableC,
			},
			{
				key: "table_d",
				panel: `#panel-warning-${number}`,
				label: "Table D",
				columns: [
					"Disturbance ID",
					"Base time",
					"Location",
					"Season",
					"Forecast",
					"Observed",
				],
				rows: tableD,
			},
		];
		const files = [];
		for (const table of tables) {
			const panel = resetPanel(
				instance,
				table.panel,
				`${table.label} will appear here after generation.`,
			);
			const records = table.rows;
			const content = staticCsv(table.columns, records);
			if (panel) {
				(_a = panel.querySelector(".layer-note")) === null ||
				_a === void 0
					? void 0
					: _a.remove();
				renderCsv(panel, [content]);
			}
			files.push({
				filename: `static_${table.key}_${Date.now()}.csv`,
				content,
			});
		}
		const matrixPanel = resetPanel(
			instance,
			`#panel-summary-${number}`,
			"Browser-computed contingency matrix and skill scores.",
		);
		if (matrixPanel) renderSummary(matrixPanel, stats);
		const summaryRows = [
			{
				hit: stats.hit,
				false_alarm: stats.false_alarm,
				miss: stats.miss,
				correct_negative: stats.correct_negative,
				total: stats.total,
			},
		];
		files.push({
			filename: `static_contingency_summary_${Date.now()}.csv`,
			content: staticCsv(
				["hit", "false_alarm", "miss", "correct_negative", "total"],
				summaryRows,
			),
		});
		filesByInstance.set(number, []);
		combinedFilesByInstance.set(number, files);
		const downloadBox = document.createElement("div");
		downloadBox.className = "results-downloads";
		const title = document.createElement("h3");
		title.textContent = "Download browser-generated CSV files";
		downloadBox.appendChild(title);
		const list = document.createElement("ul");
		files.forEach((file) => {
			const item = document.createElement("li");
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = `Download ${file.filename}`;
			button.addEventListener("click", () =>
				downloadCsvContent(file.filename, file.content),
			);
			item.appendChild(button);
			list.appendChild(item);
		});
		downloadBox.appendChild(list);
		(matrixPanel || instance).appendChild(downloadBox);
	}
	function generateStaticForInstance(
		instance,
		selectedIds,
		selectedStates,
		selectedSeasons,
		baseTimeHours,
		xHours,
		yHours,
		forecastLevel,
	) {
		if (!staticDemoData) {
			instanceStatus(instance, "Static demo data is not loaded.", true);
			return;
		}
		const selectedSeasonSet = new Set(selectedSeasons);
		const ids = selectedIds.length
			? selectedIds
			: staticDemoData.disturbances
					.filter((row) =>
						row.seasons.some((season) =>
							selectedSeasonSet.has(season),
						),
					)
					.map((row) => row.disturbance_id);
		const selectedIdSet = new Set(ids);
		const selectedStateSet = new Set(selectedStates);
		const selectedBaseHours = new Set(baseTimeHours);
		const chosen = staticDemoData.disturbances.filter(
			(row) =>
				selectedIdSet.has(row.disturbance_id) &&
				(!selectedSeasonSet.size ||
					row.seasons.some((season) =>
						selectedSeasonSet.has(season),
					)),
		);
		if (!chosen.length) {
			instanceStatus(
				instance,
				"No cyclones match the selected season(s).",
				true,
			);
			return;
		}
		const tableA = chosen.flatMap((cyclone) =>
			cyclone.table_a.filter((row) => {
				const baseTime = row["Base time"];
				if (!baseTime) return false;
				return (
					selectedBaseHours.has(new Date(baseTime).getUTCHours()) &&
					(!selectedSeasonSet.size ||
						selectedSeasonSet.has(staticSeason(baseTime))) &&
					(!selectedStateSet.size || selectedStateSet.has(row.State))
				);
			}),
		);
		const relevantKeys = new Set(
			tableA.map(
				(row) =>
					`${row["Disturbance ID"]}\u0000${row.State}\u0000${row.Location}`,
			),
		);
		const tableB = chosen.flatMap((cyclone) =>
			cyclone.table_b
				.filter(
					(row) =>
						selectedStateSet.size === 0 ||
						selectedStateSet.has(row.State),
				)
				.filter((row) =>
					relevantKeys.has(
						`${row["Disturbance ID"]}\u0000${row.State}\u0000${row.Location}`,
					),
				),
		);
		const tableBByCyclone = new Map();
		tableB.forEach((row) => {
			const key = `${row["Disturbance ID"]}\u0000${row.Location}\u0000${row.State}`;
			const entries = tableBByCyclone.get(key) || [];
			entries.push(row);
			tableBByCyclone.set(key, entries);
		});
		const relevantLocationsByCyclone = new Map();
		const baseTimesByCyclone = new Map();
		tableA.forEach((row) => {
			const baseTime = row["Base time"];
			if (!baseTime) return;
			const disturbanceId = row["Disturbance ID"];
			const locations =
				relevantLocationsByCyclone.get(disturbanceId) || new Map();
			locations.set(`${row.State}\u0000${row.Location}`, {
				location: row.Location,
				state: row.State,
			});
			relevantLocationsByCyclone.set(disturbanceId, locations);
			const baseTimes =
				baseTimesByCyclone.get(disturbanceId) || new Set();
			baseTimes.add(baseTime);
			baseTimesByCyclone.set(disturbanceId, baseTimes);
		});
		const tableC = [];
		for (const [disturbanceId, baseTimes] of baseTimesByCyclone) {
			const locations = relevantLocationsByCyclone.get(disturbanceId);
			if (!locations) continue;
			for (const baseTime of baseTimes) {
				const start = Date.parse(baseTime) + xHours * 60 * 60 * 1000;
				const end = Date.parse(baseTime) + yHours * 60 * 60 * 1000;
				for (const { location, state } of locations.values()) {
					const observations =
						tableBByCyclone.get(
							`${disturbanceId}\u0000${location}\u0000${state}`,
						) || [];
					const observed = observations.some((row) => {
						if (!row.Time || row["Distance to gale"] == null)
							return false;
						const time = Date.parse(row.Time);
						return (
							time >= start &&
							time <= end &&
							row["Distance to gale"] <= 0
						);
					});
					tableC.push({
						"Disturbance ID": disturbanceId,
						"Base time": baseTime,
						Location: location,
						Observed: observed,
					});
				}
			}
		}
		const observedByPair = new Map(
			tableC.map((row) => [
				`${row["Disturbance ID"]}\u0000${row["Base time"]}\u0000${row.Location}`,
				Boolean(row.Observed),
			]),
		);
		const tableD = tableA.map((row) => {
			const baseTime = row["Base time"] || "";
			const observed =
				observedByPair.get(
					`${row["Disturbance ID"]}\u0000${baseTime}\u0000${row.Location}`,
				) || false;
			const forecast =
				forecastLevel === "watch"
					? Boolean(row.Watch)
					: forecastLevel === "watch_warning"
						? Boolean(row.Watch || row.Warning)
						: Boolean(row.Warning);
			return {
				"Disturbance ID": row["Disturbance ID"],
				"Base time": baseTime,
				Location: row.Location,
				Season: staticSeason(baseTime),
				Forecast: forecast,
				Observed: observed,
			};
		});
		const stats = {
			hit: 0,
			false_alarm: 0,
			miss: 0,
			correct_negative: 0,
			total: tableD.length,
		};
		tableD.forEach((row) => {
			if (row.Forecast && row.Observed) stats.hit += 1;
			else if (row.Forecast) stats.false_alarm += 1;
			else if (row.Observed) stats.miss += 1;
			else stats.correct_negative += 1;
		});
		showStaticResults(instance, tableA, tableB, tableC, tableD, stats);
		instanceStatus(
			instance,
			`Computed in this browser: ${tableA.length} forecast rows, ${tableB.length} observation rows, ${stats.total} scored cases.`,
		);
	}
	async function generateForInstance(instance) {
		var _a, _b, _c, _d, _e, _f;
		const cycloneSelect = instance.querySelector(".cyclone-select");
		const stateSelect = instance.querySelector(".state-select");
		const seasonSelect = instance.querySelector(".season-select");
		if (!cycloneSelect || !stateSelect || !seasonSelect) return;
		const selectedIds = selected(cycloneSelect);
		const selectedStates = selected(stateSelect);
		const selectedSeasons = selected(seasonSelect);
		const baseTimeHours = Array.from(
			instance.querySelectorAll(".base-time-hour:checked"),
		).map((input) => Number(input.value));
		if (!selectedIds.length && !selectedSeasons.length) {
			instanceStatus(
				instance,
				"Choose one or more cyclones or seasons.",
				true,
			);
			return;
		}
		if (!baseTimeHours.length) {
			instanceStatus(
				instance,
				"Select at least one UTC base time.",
				true,
			);
			return;
		}
		const xHours = Number(
			(_b =
				(_a = instance.querySelector(".x-hours")) === null ||
				_a === void 0
					? void 0
					: _a.value) !== null && _b !== void 0
				? _b
				: 0,
		);
		const yHours = Number(
			(_d =
				(_c = instance.querySelector(".y-hours")) === null ||
				_c === void 0
					? void 0
					: _c.value) !== null && _d !== void 0
				? _d
				: 24,
		);
		if (
			!Number.isInteger(xHours) ||
			xHours < 0 ||
			!Number.isInteger(yHours) ||
			yHours <= xHours
		) {
			instanceStatus(
				instance,
				"End offset must be a whole number greater than the start offset.",
				true,
			);
			return;
		}
		if (staticDemoData) {
			const forecastLevel =
				((_e = instance.querySelector(".warning-level")) === null ||
				_e === void 0
					? void 0
					: _e.value) || "warning";
			filesByInstance.delete(instance.dataset.instance || "1");
			combinedFilesByInstance.delete(instance.dataset.instance || "1");
			generateStaticForInstance(
				instance,
				selectedIds,
				selectedStates,
				selectedSeasons,
				baseTimeHours,
				xHours,
				yHours,
				forecastLevel,
			);
			return;
		}
		const seasonsToRun = selectedSeasons.length ? selectedSeasons : [null];
		const statesToRun = selectedStates.length ? selectedStates : [null];
		const jobs = [];
		for (const season of seasonsToRun) {
			const seasonIds = selectedIds.length
				? selectedIds.filter((id) => {
						var _a;
						return (
							!season ||
							((_a = disturbances.find(
								(row) => row.disturbance_id === id,
							)) === null || _a === void 0
								? void 0
								: _a.season) === season
						);
					})
				: disturbances
						.filter((row) => row.season === season)
						.map((row) => row.disturbance_id);
			if (!seasonIds.length) continue;
			for (const state of statesToRun) {
				jobs.push({
					disturbance_ids: seasonIds,
					season,
					state,
					x_hours: xHours,
					y_hours: yHours,
					base_time_hours: baseTimeHours,
					forecast_level:
						((_f = instance.querySelector(".warning-level")) ===
							null || _f === void 0
							? void 0
							: _f.value) || "warning",
				});
			}
		}
		if (!jobs.length) {
			instanceStatus(
				instance,
				"No cyclones match the selected season(s).",
				true,
			);
			return;
		}
		const button = instance.querySelector(".generate-table");
		const instanceKey = instance.dataset.instance || "1";
		filesByInstance.delete(instanceKey);
		combinedFilesByInstance.delete(instanceKey);
		if (button) button.disabled = true;
		instanceStatus(instance, `Generating ${jobs.length} table request(s)…`);
		try {
			// The API runs each expensive request as a background job so the browser
			// never holds Azure's front-end connection open for the full calculation.
			const results = [];
			for (const [index, body] of jobs.entries()) {
				instanceStatus(
					instance,
					`Starting table request ${index + 1} of ${jobs.length}…`,
				);
				const accepted = await requestJson("/contingency-tables/", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
				results.push(
					await waitForContingencyJob(
						instance,
						accepted.job_id,
						index + 1,
						jobs.length,
					),
				);
			}
			const combined = results.reduce(
				(sum, result) => ({
					hit: sum.hit + result.stats.hit,
					false_alarm: sum.false_alarm + result.stats.false_alarm,
					miss: sum.miss + result.stats.miss,
					correct_negative:
						sum.correct_negative + result.stats.correct_negative,
					total: sum.total + result.stats.total,
				}),
				{
					hit: 0,
					false_alarm: 0,
					miss: 0,
					correct_negative: 0,
					total: 0,
				},
			);
			const mergedFiles = Object.assign(
				{},
				...results.map((result) => result.files),
			);
			const ids = [
				...new Set(results.flatMap((result) => result.disturbance_ids)),
			];
			await showRunFiles(
				instance,
				mergedFiles,
				ids,
				combined,
				baseTimeHours,
			);
			instanceStatus(
				instance,
				`Generated ${results.length} request(s) for ${baseTimeHours.map((hour) => `${String(hour).padStart(2, "0")}:00`).join(", ")} UTC; ${ids.length} disturbance(s), ${combined.total} observations.`,
			);
		} catch (error) {
			instanceStatus(
				instance,
				`Generation failed: ${error.message}`,
				true,
			);
		} finally {
			if (button) button.disabled = false;
		}
	}
	function wireTabs(instance) {
		const tabs = [...instance.querySelectorAll(".tab-button")];
		const panels = [...instance.querySelectorAll(".table-panel")];
		tabs.forEach((button, index) => {
			button.addEventListener("click", () => {
				tabs.forEach((tab) => {
					const active = tab === button;
					tab.classList.toggle("active", active);
					tab.setAttribute("aria-selected", String(active));
					tab.tabIndex = active ? 0 : -1;
				});
				panels.forEach((panel) => {
					panel.hidden =
						panel.getAttribute("aria-labelledby") !== button.id;
				});
			});
			button.addEventListener("keydown", (event) => {
				var _a;
				if (event.key !== "ArrowRight" && event.key !== "ArrowLeft")
					return;
				event.preventDefault();
				(_a =
					tabs[
						(index +
							(event.key === "ArrowRight" ? 1 : -1) +
							tabs.length) %
							tabs.length
					]) === null || _a === void 0
					? void 0
					: _a.focus();
			});
		});
	}
	function initializeInstance(instance) {
		var _a;
		populateInstanceFilters(instance);
		if (initializedInstances.has(instance)) return;
		initializedInstances.add(instance);
		wireTabs(instance);
		const cycloneSearch = instance.querySelector(".cyclone-search");
		const warningLevel = instance.querySelector(".warning-level");
		// Warning = 0-24 h and Watch = 24-48 h of the base time.
		warningLevel === null || warningLevel === void 0
			? void 0
			: warningLevel.addEventListener("change", () => {
					const hours = { warning: [0, 24], watch: [24, 48] }[
						warningLevel.value
					];
					if (!hours) return;
					instance.querySelector(".x-hours").value = String(hours[0]);
					instance.querySelector(".y-hours").value = String(hours[1]);
				});
		instance
			.querySelectorAll("select:not(.warning-level)")
			.forEach((select) => {
				wireMultiSelect(
					select,
					select.classList.contains("cyclone-select")
						? cycloneSearch
						: null,
				);
				select.addEventListener("change", () => {
					updateContext();
					if (
						select.classList.contains("cyclone-select") ||
						select.classList.contains("season-select")
					) {
						updateBestTrackWarning(instance);
					}
				});
			});
		instance.querySelectorAll(".base-time-hour").forEach((input) => {
			input.addEventListener("change", updateContext);
		});
		(_a = instance.querySelector(".generate-table")) === null ||
		_a === void 0
			? void 0
			: _a.addEventListener("click", () => {
					void generateForInstance(instance);
				});
	}
	function updateTableControls() {
		const addButton = byId("addTableBtn");
		const maxed = tableInstances.children.length >= 5;
		addButton.disabled = maxed;
		tableInstances
			.querySelectorAll(".remove-instance")
			.forEach((button) => {
				var _a;
				button.disabled =
					((_a = button.closest(".table-instance")) === null ||
					_a === void 0
						? void 0
						: _a.dataset.instance) === "1";
			});
	}
	byId("addTableBtn").addEventListener("click", () => {
		if (tableInstances.children.length >= 5) return;
		const numbers = [...tableInstances.children].map((child) =>
			Number(child.dataset.instance),
		);
		const number = Math.max(...numbers) + 1;
		const clone = firstInstance.cloneNode(true);
		clone.dataset.instance = String(number);
		const heading = clone.querySelector("h2");
		if (heading) heading.textContent = `Verification table ${number}`;
		clone
			.querySelectorAll("[id], [for], [aria-controls], [aria-labelledby]")
			.forEach((element) => {
				["id", "for", "aria-controls", "aria-labelledby"].forEach(
					(attribute) => {
						const value = element.getAttribute(attribute);
						if (value)
							element.setAttribute(
								attribute,
								value.replace(/-1\b/g, `-${number}`),
							);
					},
				);
			});
		clone.querySelectorAll(".table-panel").forEach((panel, index) => {
			panel.hidden = index !== 0;
			panel.classList.toggle("active", index === 0);
		});
		clone.querySelectorAll(".tab-button").forEach((tab, index) => {
			tab.classList.toggle("active", index === 0);
			tab.setAttribute("aria-selected", String(index === 0));
			tab.tabIndex = index === 0 ? 0 : -1;
		});
		clone.querySelectorAll(".instance-status").forEach((output) => {
			output.textContent = "";
			output.classList.remove("error");
		});
		clone.querySelectorAll(".results-downloads").forEach((output) => {
			output.remove();
		});
		clone.querySelectorAll(".api-result-table").forEach((output) => {
			output.remove();
		});
		clone.querySelectorAll(".metrics").forEach((output) => {
			output.remove();
		});
		filesByInstance.delete(String(number));
		combinedFilesByInstance.delete(String(number));
		downloadFiltersByInstance.delete(String(number));
		tableInstances.appendChild(clone);
		initializeInstance(clone);
		updateTableControls();
		updateContext();
	});
	tableInstances.addEventListener("click", (event) => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const button = target.closest(".remove-instance");
		if (button && !button.disabled) {
			const instance = button.closest(".table-instance");
			if (
				instance === null || instance === void 0
					? void 0
					: instance.dataset.instance
			) {
				filesByInstance.delete(instance.dataset.instance);
				combinedFilesByInstance.delete(instance.dataset.instance);
				downloadFiltersByInstance.delete(instance.dataset.instance);
			}
			instance === null || instance === void 0
				? void 0
				: instance.remove();
			updateTableControls();
			updateContext();
		}
	});
	byId("refreshBestTrackBtn").addEventListener("click", async () => {
		const button = byId("refreshBestTrackBtn");
		const gmlButton = byId("uploadGmlBtn");
		button.disabled = true;
		gmlButton.disabled = true;
		try {
			await upload(
				null,
				"refresh-best-track",
				"current BOM best-track CSV",
			);
		} catch (error) {
			updateUploadProgress("Best-track refresh failed", error.message, 0);
			byId("uploadStatus").classList.add("error");
		} finally {
			button.disabled = false;
			gmlButton.disabled = false;
		}
	});
	byId("downloadContingencyBtn").addEventListener("click", async () => {
		const filenames = [...new Set([...filesByInstance.values()].flat())];
		const combinedFiles = [...combinedFilesByInstance.values()].flat();
		if (!filenames.length && !combinedFiles.length) {
			status(
				"Generate a contingency table before downloading its CSV files.",
				true,
			);
			return;
		}
		const button = byId("downloadContingencyBtn");
		button.disabled = true;
		status(
			`Downloading ${filenames.length} individual and ${combinedFiles.length} combined contingency CSV file(s)…`,
		);
		try {
			for (const filename of filenames) await downloadFile(filename);
			for (const { filename, content } of combinedFiles) {
				downloadCsvContent(filename, content);
			}
			status(
				`Downloaded ${filenames.length} individual and ${combinedFiles.length} combined contingency CSV file(s).`,
			);
		} catch (error) {
			status(`Contingency-table download failed: ${error.message}`, true);
		} finally {
			button.disabled = false;
		}
	});
	byId("resetBtn").addEventListener("click", () => {
		var _a;
		while (tableInstances.children.length > 1)
			(_a = tableInstances.lastElementChild) === null || _a === void 0
				? void 0
				: _a.remove();
		for (const key of filesByInstance.keys())
			if (key !== "1") filesByInstance.delete(key);
		for (const key of combinedFilesByInstance.keys())
			if (key !== "1") combinedFilesByInstance.delete(key);
		for (const key of downloadFiltersByInstance.keys())
			if (key !== "1") downloadFiltersByInstance.delete(key);
		populateInstanceFilters(firstInstance);
		filesByInstance.delete("1");
		combinedFilesByInstance.delete("1");
		downloadFiltersByInstance.delete("1");
		restorePanelPlaceholders(firstInstance);
		firstInstance
			.querySelectorAll(".table-panel")
			.forEach((panel, index) => {
				panel.hidden = index !== 0;
			});
		firstInstance.querySelectorAll(".tab-button").forEach((tab, index) => {
			tab.classList.toggle("active", index === 0);
			tab.setAttribute("aria-selected", String(index === 0));
			tab.tabIndex = index === 0 ? 0 : -1;
		});
		firstInstance.querySelectorAll(".instance-status").forEach((el) => {
			el.textContent = "";
			el.classList.remove("error");
		});
		firstInstance.querySelector(".x-hours").value = "0";
		firstInstance.querySelector(".y-hours").value = "24";
		firstInstance.querySelector(".warning-level").value = "warning";
		firstInstance.querySelectorAll(".base-time-hour").forEach((input) => {
			input.checked = true;
		});
		byId("gmlUploadInput").value = "";
		byId("uploadProgress").hidden = true;
		status("");
		updateTableControls();
		updateContext();
	});
	byId("backToVisualizer").addEventListener("click", () => {
		window.location.href = "visualize.html";
	});
	wireUpload("gmlUploadInput", "uploadGmlBtn", "upload", "GML archive");
	initializeInstance(firstInstance);
	updateTableControls();
	updateContext();
	status("Loading cyclone and state filters…");
	void loadFilterOptions()
		.then(() => {
			status("");
			const cyclone = firstInstance.querySelector(".cyclone-select");
			if (savedContext.distId && cyclone && selected(cyclone).length)
				void generateForInstance(firstInstance);
		})
		.catch((error) =>
			status(`Could not load filter options: ${error.message}`, true),
		);
})();
