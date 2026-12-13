const status = document.getElementById("initializationStatus");
let initializationRequested = false;
const staticDemoReady = fetch("static-demo.json")
	.then((response) => {
		if (response.ok) {
			document.getElementById("pagesDemoDisclaimer").hidden = false;
		}
		return response.ok;
	})
	.catch(() => false);

document.querySelectorAll("[data-destination]").forEach((link) => {
	link.addEventListener("click", async () => {
		if (initializationRequested) return;
		initializationRequested = true;
		if (await staticDemoReady) {
			status.textContent =
				"Static demo mode: this site uses the published JSON data bundle.";
			return;
		}
		status.textContent = "Checking backend data readiness...";
		fetch("initialize")
			.then((response) => response.json())
			.then((data) => {
				status.textContent = data.message;
			})
			.catch(() => {
				status.textContent =
					"The page opened, but backend readiness could not be checked.";
			});
	});
});
