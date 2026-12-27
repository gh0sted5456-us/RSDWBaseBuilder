/**
 * Region-aware privacy & compliance notices (NA / CA / EU-UK / International)
 * shared between the desktop Settings UI, installer handoff, and unit tests.
 */

const EU_EEA_UK_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "GB", "UK", "IS", "LI", "NO", "CH",
]);

const NA_COUNTRIES = new Set(["US", "MX", "PR", "VI", "GU"]);

const PRIVACY_NOTICES = {
  NA: {
    code: "NA",
    label: "United States / North America (CCPA / CPRA)",
    framework: "CCPA / CPRA & US State Privacy",
    defaultOnlineOptIn: true,
    summary:
      "North America Privacy Notice (US CCPA / CPRA): RSDW Base Builder is a local-first desktop app with zero telemetry, zero ads, and no sale or sharing of personal information. Projects, presets, and mod caches are stored locally on your PC. When Online Features are enabled, the app connects only on demand to GitHub Releases (updates), Nexus Mods / RSDWBuilds (community catalog), and api.ipify.org (to display your public IP when hosting a Public Project Room). You can toggle Online Features OFF anytime in Settings.",
  },
  CA: {
    code: "CA",
    label: "Canada (PIPEDA & Quebec Law 25)",
    framework: "PIPEDA & Quebec Law 25",
    defaultOnlineOptIn: false,
    summary:
      "Express Consent Notice (Canada — PIPEDA / Law 25): RSDW Base Builder collects zero analytics, zero tracking cookies, and stores your builds strictly locally on your computer. Enabling Online Features (updates, community feeds, public IP lookup for Project Rooms) or LAN Discovery is strictly optional and requires your express opt-in. You may withdraw consent and disable Online Features or LAN Discovery anytime in Settings, or erase all local files by deleting your AppData folder.",
  },
  EU: {
    code: "EU",
    label: "European Union / EEA / UK (GDPR)",
    framework: "EU GDPR (2016/679) & UK GDPR",
    defaultOnlineOptIn: false,
    summary:
      "GDPR Privacy Notice (Art. 6 & Art. 13): RSDW Base Builder operates locally by default with zero telemetry, zero cookies, and zero tracking servers. Optional Online Features (GitHub updates, Nexus/RSDWBuilds catalog, and api.ipify.org public IP lookup for Public Project Rooms) remain OFF unless you explicitly opt in (Art. 6(1)(a) consent). Direct P2P Project Rooms share only your chosen display name and build data directly with connected peers. You can withdraw consent anytime in Settings and exercise erasure by uninstalling and deleting %APPDATA%\\RSDWBaseBuilder.",
  },
  INTL: {
    code: "INTL",
    label: "Other / International",
    framework: "Local-First Privacy Standard",
    defaultOnlineOptIn: true,
    summary:
      "RSDW Base Builder runs locally on your computer with zero telemetry or tracking. Optional Online Features connect only to GitHub Releases, Nexus Mods / RSDWBuilds, and api.ipify.org when enabled, and can be toggled OFF anytime in Settings.",
  },
};

function classifyPrivacyRegion(countryOrLocale = "") {
  const raw = String(countryOrLocale || "").trim().toUpperCase();
  if (!raw) return "INTL";
  if (raw === "NA" || raw === "CA" || raw === "EU" || raw === "INTL") return raw;
  // Extract 2-letter country code from locale strings like "en-US", "fr_CA", "de-DE"
  const parts = raw.split(/[-_]/).filter(Boolean);
  const cc = parts.length >= 2 ? parts[parts.length - 1] : parts[0];
  if (cc === "CA") return "CA";
  if (EU_EEA_UK_COUNTRIES.has(cc)) return "EU";
  if (NA_COUNTRIES.has(cc)) return "NA";
  return "INTL";
}

function detectSystemPrivacyRegion() {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG || "";
    return classifyPrivacyRegion(loc);
  } catch {
    return "INTL";
  }
}

function getPrivacyNotice(regionCode = "") {
  const code = classifyPrivacyRegion(regionCode || detectSystemPrivacyRegion());
  return PRIVACY_NOTICES[code] || PRIVACY_NOTICES.INTL;
}

module.exports = {
  PRIVACY_NOTICES,
  EU_EEA_UK_COUNTRIES,
  classifyPrivacyRegion,
  detectSystemPrivacyRegion,
  getPrivacyNotice,
};
