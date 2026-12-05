#!/usr/bin/env python3
"""Build verified astronomical dataset for the Galactic & Habitable Worlds Interactive Atlas.

Fetches live data from:
1. PHL Habitable Worlds Catalog (hwc.csv) - all Conservative & Optimistic candidates
2. NASA Exoplanet Archive (pscomppars) via TAP ADQL API - sibling planets, nearby stars,
   and post-March-2024 discoveries evaluated via Kopparapu et al. (2014) HZ equations
3. Curated Solar System (NASA Planetary Fact Sheet), nearby stars (<15 ly), spectral
   landmarks, and galaxies (Milky Way + Local Group + extragalactic candidates)
4. Verified Wikipedia/Wikimedia/NASA image URLs and NASA/SIMBAD reference links.
"""

from __future__ import annotations

import concurrent.futures
import csv
import datetime
import io
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

PC_TO_LY = 3.261563777
USER_AGENT = "GalacticMapEducationalAtlas/1.0 (https://exoplanetarchive.ipac.caltech.edu)"

PHL_CSV_URL = "https://www.hpcf.upr.edu/~abel/phl/hwc/data/hwc.csv"
NASA_TAP_URL = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"

# Canonical star name normalization across NASA pscomppars, PHL HWC, and common names
STAR_ALIASES: dict[str, str] = {
    "proxima cen": "Proxima Centauri",
    "proxima centauri": "Proxima Centauri",
    "alf cen c": "Proxima Centauri",
    "hd 95735": "Lalande 21185",
    "lalande 21185": "Lalande 21185",
    "eps eri": "Epsilon Eridani",
    "epsilon eridani": "Epsilon Eridani",
    "gj 887": "Lacaille 9352 (GJ 887)",
    "lacaille 9352": "Lacaille 9352 (GJ 887)",
    "gj 15 a": "Groombridge 34 A (GJ 15 A)",
    "groombridge 34 a": "Groombridge 34 A (GJ 15 A)",
    "eps ind a": "Epsilon Indi A",
    "epsilon indi a": "Epsilon Indi A",
    "tau cet": "Tau Ceti",
    "tau ceti": "Tau Ceti",
    "gj 273": "Luyten's Star (GJ 273)",
    "luyten's star": "Luyten's Star (GJ 273)",
    "barnard's star": "Barnard's Star",
    "barnard's star ": "Barnard's Star",
    "gl 725 b": "Struve 2398 B (Gl 725 B)",
    "gj 725 b": "Struve 2398 B (Gl 725 B)",
    "gj 667 c": "Gliese 667 C",
    "gj 667c": "Gliese 667 C",
    "gj 229": "Gliese 229 A",
    "gj 229 a": "Gliese 229 A",
    "gj 180": "Gliese 180",
    "gj 163": "Gliese 163",
    "gj 433": "Gliese 433",
    "gj 357": "Gliese 357",
    "gj 367": "Gliese 367",
    "gj 514": "Gliese 514",
    "gj 682": "Gliese 682",
    "gj 1002": "Gliese 1002",
    "gj 1061": "Gliese 1061",
    "gj 3293": "Gliese 3293",
    "gj 3323": "Gliese 3323",
    "gj 3138": "Gliese 3138",
    "gliese 12": "Gliese 12",
    "wolf 1069": "Wolf 1069",
    "ross 128": "Ross 128",
    "ross 508": "Ross 508",
    "teegarden's star": "Teegarden's Star",
    "trappist-1": "TRAPPIST-1",
    "hn lib": "HN Librae (GJ 555)",
    "hd 40307": "HD 40307",
    "hd 216520": "HD 216520",
    "hd 20794": "82 G. Eridani (HD 20794)",
    "55 cnc b": "55 Cancri B",
}


def canonical_star_name(name: str) -> str:
    clean = re.sub(r"\s+", " ", (name or "").strip())
    return STAR_ALIASES.get(clean.lower(), clean)


def slugify(text: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "_", text.strip().lower()).strip("_")
    return s or "item"


def safe_float(val: Any) -> float | None:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return None if (math.isnan(f) or math.isinf(f)) else f
    s = str(val).strip()
    if not s or s.lower() in {"nan", "inf", "-inf", "null", "none", ""}:
        return None
    try:
        f = float(s)
        return None if (math.isnan(f) or math.isinf(f)) else f
    except ValueError:
        return None


def safe_int(val: Any) -> int | None:
    f = safe_float(val)
    return int(round(f)) if f is not None else None


def ra_dec_to_galactic(ra_deg: float, dec_deg: float) -> tuple[float, float]:
    """Convert ICRS/J2000 RA, Dec (deg) to Galactic l, b (deg) using standard IAU 1958 matrix."""
    ra = math.radians(ra_deg)
    dec = math.radians(dec_deg)
    ra_ngp = math.radians(192.85948)
    dec_ngp = math.radians(27.12825)
    l_ncp = math.radians(122.93192)

    sin_b = math.sin(dec) * math.sin(dec_ngp) + math.cos(dec) * math.cos(dec_ngp) * math.cos(ra - ra_ngp)
    sin_b = max(-1.0, min(1.0, sin_b))
    b = math.asin(sin_b)

    y = math.cos(dec) * math.sin(ra - ra_ngp)
    x = math.sin(dec) * math.cos(dec_ngp) - math.cos(dec) * math.sin(dec_ngp) * math.cos(ra - ra_ngp)
    l = (l_ncp - math.atan2(y, x)) % (2.0 * math.pi)
    return round(math.degrees(l), 4), round(math.degrees(b), 4)


def kopparapu_hz_fluxes(teff: float) -> dict[str, float]:
    """Exact Kopparapu et al. (2014, ApJ 787 L29, 1 Earth-mass) habitable zone flux limits."""
    t_clamped = min(max(teff, 2600.0), 7200.0)
    ts = t_clamped - 5780.0
    coeffs = {
        "recentVenus": (1.776, 2.136e-4, 2.533e-8, -1.332e-11, -3.097e-15),
        "runawayGH": (1.107, 1.332e-4, 1.580e-8, -8.308e-12, -1.931e-15),
        "maxGH": (0.356, 6.171e-5, 1.698e-9, -3.198e-12, -5.575e-16),
        "earlyMars": (0.320, 5.547e-5, 1.526e-9, -2.874e-12, -5.011e-16),
    }
    out = {}
    for k, (s0, a, b, c, d) in coeffs.items():
        out[k] = s0 + a * ts + b * (ts**2) + c * (ts**3) + d * (ts**4)
    return out


def compute_hz_au(lum_solar: float | None, teff: float | None) -> dict[str, float | None]:
    if not lum_solar or lum_solar <= 0 or not teff:
        return {"conMin": None, "conMax": None, "optMin": None, "optMax": None}
    fx = kopparapu_hz_fluxes(teff)
    return {
        "optMin": round(math.sqrt(lum_solar / fx["recentVenus"]), 4),
        "conMin": round(math.sqrt(lum_solar / fx["runawayGH"]), 4),
        "conMax": round(math.sqrt(lum_solar / fx["maxGH"]), 4),
        "optMax": round(math.sqrt(lum_solar / fx["earlyMars"]), 4),
    }


def classify_kopparapu_habitability(
    teff: float | None,
    insol: float | None,
    radius_re: float | None,
    mass_me: float | None,
) -> str:
    if teff is None or insol is None or insol <= 0:
        return "none"
    fx = kopparapu_hz_fluxes(teff)
    in_con_hz = fx["maxGH"] <= insol <= fx["runawayGH"]
    in_opt_hz = fx["earlyMars"] <= insol <= fx["recentVenus"]
    if not in_opt_hz:
        return "none"

    rocky_con = (radius_re is not None and 0.5 < radius_re <= 1.6) or (
        radius_re is None and mass_me is not None and 0.1 < mass_me <= 3.0
    )
    rocky_opt = (radius_re is not None and 0.5 < radius_re <= 2.5) or (
        radius_re is None and mass_me is not None and 0.1 < mass_me <= 10.0
    )
    if in_con_hz and rocky_con:
        return "conservative"
    if rocky_opt:
        return "optimistic"
    return "none"


def compute_esi(radius_re: float | None, insol: float | None) -> float | None:
    """Two-parameter interior/surface Earth Similarity Index approximation."""
    if radius_re is None or insol is None or radius_re <= 0 or insol <= 0:
        return None
    r_term = max(0.0, 1.0 - abs((radius_re - 1.0) / (radius_re + 1.0))) ** 0.57
    f_term = max(0.0, 1.0 - abs((insol - 1.0) / (insol + 1.0))) ** 0.70
    return round(math.sqrt(r_term * f_term), 3)


def spectral_bucket(spectype: str | None, teff: float | None) -> str:
    s = (spectype or "").strip().upper()
    # White dwarfs / brown dwarfs
    if s.startswith("D") or "WD" in s or "WHITE DWARF" in s:
        return "WD"
    if s.startswith(("L", "T", "Y")) or "BROWN" in s:
        return "BD"
    for ch in ("O", "B", "A", "F", "G", "K", "M"):
        if s.startswith(ch):
            return ch
    if teff is not None:
        if teff >= 30000:
            return "O"
        if teff >= 10000:
            return "B"
        if teff >= 7500:
            return "A"
        if teff >= 6000:
            return "F"
        if teff >= 5200:
            return "G"
        if teff >= 3700:
            return "K"
        if teff >= 2400:
            return "M"
        return "BD"
    return "M"


def planet_class_from_metrics(
    radius_re: float | None, mass_me: float | None, p_type: str | None = None
) -> str:
    pt = (p_type or "").lower()
    if "jovian" in pt or "gas" in pt:
        return "gas_giant"
    if "neptun" in pt or "sub-nept" in pt:
        return "sub_neptune"
    if "superterran" in pt or "super-earth" in pt:
        return "super_earth"
    if "terran" in pt or "subterran" in pt or "rocky" in pt:
        return "terrestrial"

    if radius_re is not None:
        if radius_re <= 1.55:
            return "terrestrial"
        if radius_re <= 2.1:
            return "super_earth"
        if radius_re <= 6.0:
            return "sub_neptune"
        return "gas_giant"
    if mass_me is not None:
        if mass_me <= 2.5:
            return "terrestrial"
        if mass_me <= 10.0:
            return "super_earth"
        if mass_me <= 50.0:
            return "sub_neptune"
        return "gas_giant"
    return "terrestrial"


def discovery_bucket(method: str | None) -> str:
    m = (method or "").lower()
    if "solar" in m:
        return "solar_system"
    if "transit" in m:
        return "transit"
    if "radial" in m:
        return "radial_velocity"
    return "other"


def http_get_text(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def tap_query(adql: str) -> list[dict[str, Any]]:
    url = NASA_TAP_URL + "?" + urllib.parse.urlencode({"query": adql, "format": "json"})
    return json.loads(http_get_text(url, timeout=45))


def fetch_wikipedia_image(wiki_title: str) -> tuple[str | None, str | None]:
    """Fetch thumbnail image URL and credit description from Wikipedia REST API."""
    # Avoid double-encoding if wiki_title already contains %
    clean_title = urllib.parse.unquote(wiki_title).replace(" ", "_")
    api_url = "https://en.wikipedia.org/api/rest_v1/page/summary/" + urllib.parse.quote(
        clean_title, safe="_-()'"
    )
    try:
        data = json.loads(http_get_text(api_url, timeout=12))
        thumb = (data.get("thumbnail") or {}).get("source")
        orig = (data.get("originalimage") or {}).get("source")
        # Prefer thumbnail as-returned (Wikimedia enforces exact thumb widths)
        for candidate in (thumb, orig):
            if not candidate:
                continue
            try:
                req = urllib.request.Request(
                    candidate, method="HEAD", headers={"User-Agent": USER_AGENT}
                )
                with urllib.request.urlopen(req, timeout=10) as r:
                    ctype = r.headers.get("Content-Type", "")
                    if r.status == 200 and ctype.startswith("image/"):
                        return candidate, "NASA / ESA / Wikimedia Commons"
            except Exception:
                continue
    except Exception:
        pass
    return None, None


def verify_url_ok(url: str) -> bool:
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=8) as r:
            return 200 <= r.status < 400
    except Exception:
        return False


def build_curated_galaxies() -> list[dict[str, Any]]:
    return [
        {
            "id": "gal_milky_way",
            "type": "galaxy",
            "name": "Milky Way Galaxy",
            "shortName": "Milky Way",
            "galaxyType": "Barred Spiral (SBbc)",
            "distanceLy": 0.0,
            "distanceLabel": "Home Galaxy (Sun is 26,670 ly from Galactic Center)",
            "diameterLy": 105700,
            "estimatedStars": "100–400 billion",
            "starsNumeric": 250e9,
            "glon": 0.0,
            "glat": 0.0,
            "exoplanetContext": "Home to 100% of all confirmed exoplanets and all known potentially habitable worlds.",
            "description": (
                "Our home barred spiral galaxy. The Solar System orbits within the Orion–Cygnus Spur at roughly "
                "26,670 light-years from Sagittarius A*, taking ~230 million years per galactic revolution. Every "
                "confirmed exoplanet discovered by NASA's Kepler, K2, TESS, and ground observatories resides inside "
                "the Milky Way—almost all within a few thousand light-years of the Sun."
            ),
            "wikiTitle": "Milky_Way",
            "learnMoreUrl": "https://science.nasa.gov/resource/the-milky-way-galaxy/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Milky_Way",
        },
        {
            "id": "gal_sagittarius_dwarf",
            "type": "galaxy",
            "name": "Sagittarius Dwarf Spheroidal Galaxy",
            "shortName": "Sagittarius Dwarf",
            "galaxyType": "Dwarf Elliptical / Spheroidal (dSph)",
            "distanceLy": 65000.0,
            "distanceLabel": "~65,000 ly",
            "diameterLy": 10000,
            "estimatedStars": "~10–20 million",
            "starsNumeric": 15e6,
            "glon": 5.57,
            "glat": -14.17,
            "exoplanetContext": "No confirmed exoplanets yet; stellar streams from this dwarf galaxy pass through the Solar neighborhood.",
            "description": (
                "A satellite dwarf galaxy currently being tidally disrupted and absorbed by the Milky Way. Repeated "
                "passages of the Sagittarius Dwarf through the Milky Way disk may have triggered starbursts—including "
                "one around the time our Solar System formed 4.6 billion years ago."
            ),
            "wikiTitle": "Sagittarius_Dwarf_Spheroidal_Galaxy",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Sagittarius_Dwarf_Spheroidal_Galaxy",
            "secondaryUrl": "https://science.nasa.gov/universe/galaxies/",
        },
        {
            "id": "gal_lmc",
            "type": "galaxy",
            "name": "Large Magellanic Cloud (LMC)",
            "shortName": "Large Magellanic Cloud",
            "galaxyType": "Magellanic Spiral / Dwarf (SB(s)m)",
            "distanceLy": 163000.0,
            "distanceLabel": "~163,000 ly",
            "diameterLy": 32200,
            "estimatedStars": "~20–30 billion",
            "starsNumeric": 25e9,
            "glon": 280.47,
            "glat": -32.89,
            "exoplanetContext": "No confirmed exoplanets yet due to distance; hosts the Tarantula Nebula starburst region.",
            "description": (
                "The brightest and most massive satellite galaxy orbiting the Milky Way, visible to the naked eye from "
                "the Southern Hemisphere. It contains the Tarantula Nebula (30 Doradus), the most active star-forming "
                "region in the entire Local Group."
            ),
            "wikiTitle": "Large_Magellanic_Cloud",
            "learnMoreUrl": "https://science.nasa.gov/universe/galaxies/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Large_Magellanic_Cloud",
        },
        {
            "id": "gal_smc",
            "type": "galaxy",
            "name": "Small Magellanic Cloud (SMC)",
            "shortName": "Small Magellanic Cloud",
            "galaxyType": "Dwarf Irregular (SB(s)m pec)",
            "distanceLy": 200000.0,
            "distanceLabel": "~200,000 ly",
            "diameterLy": 18900,
            "estimatedStars": "~3 billion",
            "starsNumeric": 3e9,
            "glon": 302.81,
            "glat": -44.33,
            "exoplanetContext": "No confirmed exoplanets yet; lower metallicity than the Milky Way.",
            "description": (
                "A dwarf irregular galaxy paired with the LMC in orbit around the Milky Way. Its stars have lower "
                "heavy-element abundance (metallicity) than the Sun, making it a prime laboratory for studying planet "
                "formation conditions in the early universe."
            ),
            "wikiTitle": "Small_Magellanic_Cloud",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Small_Magellanic_Cloud",
            "secondaryUrl": "https://science.nasa.gov/universe/galaxies/",
        },
        {
            "id": "gal_andromeda",
            "type": "galaxy",
            "name": "Andromeda Galaxy (M31)",
            "shortName": "Andromeda (M31)",
            "galaxyType": "Barred Spiral (SA(s)b)",
            "distanceLy": 2537000.0,
            "distanceLabel": "~2.54 million ly",
            "diameterLy": 152000,
            "estimatedStars": "~1 trillion",
            "starsNumeric": 1000e9,
            "glon": 121.17,
            "glat": -21.57,
            "exoplanetContext": "Hosts unconfirmed microlensing candidate PA-99-N2 (~6.3 Jupiter masses, 1999 event).",
            "description": (
                "The nearest major spiral galaxy to the Milky Way and the largest member of the Local Group. On a "
                "trajectory to merge with the Milky Way in ~4.5 billion years. In 1999, gravitational microlensing "
                "detected a tentative planet candidate (PA-99-N2) within M31."
            ),
            "wikiTitle": "Andromeda_Galaxy",
            "learnMoreUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-31/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Andromeda_Galaxy",
        },
        {
            "id": "gal_triangulum",
            "type": "galaxy",
            "name": "Triangulum Galaxy (M33)",
            "shortName": "Triangulum (M33)",
            "galaxyType": "Unbarred Spiral (SA(s)cd)",
            "distanceLy": 2730000.0,
            "distanceLabel": "~2.73 million ly",
            "diameterLy": 61100,
            "estimatedStars": "~40 billion",
            "starsNumeric": 40e9,
            "glon": 133.61,
            "glat": -31.33,
            "exoplanetContext": "No confirmed exoplanets yet; rich in young H II star-forming regions.",
            "description": (
                "The third-largest galaxy in the Local Group after Andromeda and the Milky Way, forming stars at a "
                "significantly higher rate per unit area than Andromeda."
            ),
            "wikiTitle": "Triangulum_Galaxy",
            "learnMoreUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-33/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Triangulum_Galaxy",
        },
        {
            "id": "gal_whirlpool",
            "type": "galaxy",
            "name": "Whirlpool Galaxy (M51)",
            "shortName": "Whirlpool (M51)",
            "galaxyType": "Grand-Design Spiral (SA(s)bc pec)",
            "distanceLy": 28000000.0,
            "distanceLabel": "~28 million ly",
            "diameterLy": 76900,
            "estimatedStars": "~160 billion",
            "starsNumeric": 160e9,
            "glon": 104.85,
            "glat": 68.56,
            "exoplanetContext": "Hosts M51-ULS-1b, the strongest extragalactic X-ray transit planet candidate (2021).",
            "description": (
                "A classic interacting grand-design spiral galaxy in Canes Venatici. Using NASA's Chandra X-ray "
                "Observatory, astronomers detected a candidate Saturn-sized planet (M51-ULS-1b) eclipsing an X-ray "
                "binary system 28 million light-years away."
            ),
            "wikiTitle": "Whirlpool_Galaxy",
            "learnMoreUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-51/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Whirlpool_Galaxy",
        },
        {
            "id": "gal_sombrero",
            "type": "galaxy",
            "name": "Sombrero Galaxy (M104)",
            "shortName": "Sombrero (M104)",
            "galaxyType": "Unbarred Spiral / Lenticular (SA(s)a)",
            "distanceLy": 31100000.0,
            "distanceLabel": "~31.1 million ly",
            "diameterLy": 49000,
            "estimatedStars": "~100 billion",
            "starsNumeric": 100e9,
            "glon": 298.46,
            "glat": 51.15,
            "exoplanetContext": "No confirmed exoplanets yet; hosts ~2,000 globular clusters (10× Milky Way).",
            "description": (
                "Famous for its brilliant central bulge, sweeping dust lane, and vast halo of globular clusters, "
                "located near the edge of the Virgo Cluster at 31.1 million light-years."
            ),
            "wikiTitle": "Sombrero_Galaxy",
            "learnMoreUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-104/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Sombrero_Galaxy",
        },
        {
            "id": "gal_barnard",
            "type": "galaxy",
            "name": "Barnard's Galaxy (NGC 6822)",
            "shortName": "Barnard's (NGC 6822)",
            "galaxyType": "Barred Irregular Dwarf (IB(s)m)",
            "distanceLy": 1630000.0,
            "distanceLabel": "~1.63 million ly",
            "diameterLy": 7000,
            "estimatedStars": "~10 million",
            "starsNumeric": 10e6,
            "glon": 25.34,
            "glat": -18.40,
            "exoplanetContext": "No confirmed exoplanets yet; active Local Group dwarf rich in young O/B stars.",
            "description": (
                "A nearby isolated barred irregular dwarf galaxy in Sagittarius. Its low heavy-element content mirrors "
                "early-universe galaxies, helping astronomers study how rocky planets form in metal-poor environments."
            ),
            "wikiTitle": "Barnard's_Galaxy",
            "learnMoreUrl": "https://science.nasa.gov/mission/webb/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Barnard%27s_Galaxy",
        },
        {
            "id": "gal_centaurus_a",
            "type": "galaxy",
            "name": "Centaurus A (NGC 5128)",
            "shortName": "Centaurus A",
            "galaxyType": "Lenticular / Active Elliptical (S0 pec)",
            "distanceLy": 12000000.0,
            "distanceLabel": "~12 million ly",
            "diameterLy": 60000,
            "estimatedStars": "~100 billion",
            "starsNumeric": 100e9,
            "glon": 309.52,
            "glat": 19.42,
            "exoplanetContext": "No individual exoplanets resolved yet; nearest giant active radio galaxy.",
            "description": (
                "The closest active galactic nucleus to Earth—likely the result of a merger between a giant elliptical "
                "galaxy and a smaller spiral galaxy, launching relativistic jets from a 55-million-solar-mass black hole."
            ),
            "wikiTitle": "Centaurus_A",
            "learnMoreUrl": "https://science.nasa.gov/universe/galaxies/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Centaurus_A",
        },
        {
            "id": "gal_q0957",
            "type": "galaxy",
            "name": "Twin Quasar Lens Galaxy (Q0957+561 / YGKOW G1)",
            "shortName": "Twin Quasar Lens (G1)",
            "galaxyType": "Giant Elliptical Lens Galaxy",
            "distanceLy": 3700000000.0,
            "distanceLabel": "~3.7 billion ly (z = 0.36)",
            "diameterLy": 180000,
            "estimatedStars": "~500 billion",
            "starsNumeric": 500e9,
            "glon": 158.14,
            "glat": 47.76,
            "exoplanetContext": "Hosts microlensing planet candidate Q0957+561 b (~3 Earth-mass signal, Schild 1996).",
            "description": (
                "A massive elliptical galaxy 3.7 billion light-years away acting as a cosmic gravitational lens that "
                "splits the light of a background quasar into two images. Rapid microlensing fluctuations analyzed by "
                "Schild (1996) suggested a planetary-mass body (~3 M⊕) inside this distant galaxy."
            ),
            "wikiTitle": "Twin_Quasar",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Twin_Quasar",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
        },
        {
            "id": "gal_rxj1131",
            "type": "galaxy",
            "name": "RX J1131−1231 Lens Galaxy",
            "shortName": "RX J1131−1231 Lens",
            "galaxyType": "Elliptical Gravitational Lens Galaxy",
            "distanceLy": 3800000000.0,
            "distanceLabel": "~3.8 billion ly (z = 0.295)",
            "diameterLy": 140000,
            "estimatedStars": "~400 billion",
            "starsNumeric": 400e9,
            "glon": 272.64,
            "glat": 45.65,
            "exoplanetContext": "Chandra X-ray microlensing detected a population of ~2,000 unbound rogue planets per star (2018).",
            "description": (
                "A foreground elliptical galaxy 3.8 billion light-years away lensing a bright quasar. Using NASA's "
                "Chandra X-ray Observatory, Dai & Guerras (2018) measured X-ray line shifts indicating trillions of "
                "free-floating Moon-to-Jupiter-mass planets roaming within this galaxy."
            ),
            "wikiTitle": "RX_J1131-1231",
            "learnMoreUrl": "https://chandra.harvard.edu/press/18_releases/press_020218.html",
            "secondaryUrl": "https://en.wikipedia.org/wiki/RX_J1131-1231",
        },
        {
            "id": "gal_q2237",
            "type": "galaxy",
            "name": "Einstein Cross Lens Galaxy (Q2237+0305 / Huchra's Lens)",
            "shortName": "Einstein Cross (Q2237)",
            "galaxyType": "Barred Spiral Lens Galaxy (SB)",
            "distanceLy": 400000000.0,
            "distanceLabel": "~400 million ly (z = 0.0394)",
            "diameterLy": 80000,
            "estimatedStars": "~100 billion",
            "starsNumeric": 100e9,
            "glon": 79.11,
            "glat": -46.63,
            "exoplanetContext": "Quasar microlensing monitoring probes planetary-to-substellar mass bodies in its central bulge.",
            "description": (
                "A foreground barred spiral galaxy ~400 million light-years away whose dense central bulge gravitationally "
                "lenses a distant 8-billion-ly quasar into four symmetric images (the famous Einstein Cross). Monitoring "
                "brightness flickering across the four images probes substellar and planetary-mass microlenses inside it."
            ),
            "wikiTitle": "Einstein_Cross",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Einstein_Cross",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
        },
    ]


def build_solar_system() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Sun + 8 planets + 5 notable dwarf planets & habitable ocean moons (NASA Planetary Fact Sheet)."""
    sun = {
        "id": "star_sun",
        "type": "star",
        "name": "The Sun (Sol)",
        "galaxyId": "gal_milky_way",
        "distanceLy": 0.0,
        "distancePc": 0.0,
        "glon": 0.0,
        "glat": 0.0,
        "ra": None,
        "dec": None,
        "spectralType": "G2V",
        "spectralBucket": "G",
        "teffK": 5778.0,
        "radiusSolar": 1.0,
        "massSolar": 1.0,
        "luminositySolar": 1.0,
        "ageGyr": 4.60,
        "constellation": "Solar System Center",
        "hzConMinAu": 0.95,
        "hzConMaxAu": 1.67,
        "hzOptMinAu": 0.75,
        "hzOptMaxAu": 1.77,
        "isSolarSystem": True,
        "isNearby": True,
        "summary": (
            "A G2V yellow main-sequence dwarf star containing 99.86% of the Solar System's mass. Its steady luminosity "
            "and ~10-billion-year main-sequence lifespan created the benchmark Goldilocks Habitable Zone where Earth thrives."
        ),
        "wikiTitle": "Sun",
        "learnMoreUrl": "https://science.nasa.gov/sun/",
        "secondaryUrl": "https://en.wikipedia.org/wiki/Sun",
    }

    # Exact NASA Planetary Fact Sheet values + J2000 Ecliptic Orbital Elements
    bodies = [
        {
            "id": "pl_mercury",
            "name": "Mercury",
            "habitability": "none",
            "planetClass": "terrestrial",
            "semiMajorAu": 0.387,
            "inclinationDeg": 7.00,
            "ascNodeDeg": 48.33,
            "argPeriDeg": 29.12,
            "earthDistLabel": "0.61 AU avg (0.52–1.48 AU; 77–222 million km)",
            "radiusRe": 0.383,
            "massMe": 0.0553,
            "gravityG": 0.378,
            "densityGcm3": 5.427,
            "insolEarth": 6.67,
            "tempEqK": 440.0,
            "tempSurfK": 440.0,
            "orbitalPeriodDays": 87.97,
            "eccentricity": 0.2056,
            "esi": 0.596,
            "moons": 0,
            "atmosphere": "Trace exosphere (O₂, Na, H₂, He, K)",
            "summary": "Smallest, innermost rocky planet. Extreme −180 °C to +430 °C swings and no breathable atmosphere.",
            "wikiTitle": "Mercury_(planet)",
            "learnMoreUrl": "https://science.nasa.gov/mercury/",
        },
        {
            "id": "pl_venus",
            "name": "Venus",
            "habitability": "none",
            "planetClass": "terrestrial",
            "semiMajorAu": 0.723,
            "inclinationDeg": 3.39,
            "ascNodeDeg": 76.68,
            "argPeriDeg": 54.88,
            "earthDistLabel": "0.28 AU closest (38–261 million km; ~2.1–14.5 light-min)",
            "radiusRe": 0.949,
            "massMe": 0.815,
            "gravityG": 0.907,
            "densityGcm3": 5.243,
            "insolEarth": 1.91,
            "tempEqK": 227.0,
            "tempSurfK": 737.0,
            "orbitalPeriodDays": 224.70,
            "eccentricity": 0.0067,
            "esi": 0.444,
            "moons": 0,
            "atmosphere": "92 bar CO₂ (96.5%), N₂ (3.5%), H₂SO₄ clouds",
            "summary": "Earth's structural twin in size and mass, but a runaway CO₂ greenhouse heats its surface to 464 °C under 92× Earth pressure.",
            "wikiTitle": "Venus",
            "learnMoreUrl": "https://science.nasa.gov/venus/",
        },
        {
            "id": "pl_earth",
            "name": "Earth",
            "habitability": "earth",
            "planetClass": "terrestrial",
            "semiMajorAu": 1.000,
            "inclinationDeg": 0.00,
            "ascNodeDeg": 0.00,
            "argPeriDeg": 102.94,
            "earthDistLabel": "0.00 AU (Our Home World)",
            "radiusRe": 1.000,
            "massMe": 1.000,
            "gravityG": 1.000,
            "densityGcm3": 5.514,
            "insolEarth": 1.00,
            "tempEqK": 255.0,
            "tempSurfK": 288.0,
            "orbitalPeriodDays": 365.256,
            "eccentricity": 0.0167,
            "esi": 1.000,
            "moons": 1,
            "atmosphere": "1.01 bar: 78% N₂, 21% O₂, 0.9% Ar, 0.04% CO₂",
            "summary": "The cosmic baseline for human life: liquid surface oceans (71%), plate tectonics, protective magnetosphere, and a 21% O₂ nitrogen-buffered atmosphere.",
            "wikiTitle": "Earth",
            "learnMoreUrl": "https://science.nasa.gov/earth/",
        },
        {
            "id": "pl_mars",
            "name": "Mars",
            "habitability": "none",
            "planetClass": "terrestrial",
            "semiMajorAu": 1.524,
            "inclinationDeg": 1.85,
            "ascNodeDeg": 49.56,
            "argPeriDeg": 286.50,
            "earthDistLabel": "0.52 AU closest (54.6–401 million km; ~3–22 light-min)",
            "radiusRe": 0.532,
            "massMe": 0.107,
            "gravityG": 0.377,
            "densityGcm3": 3.933,
            "insolEarth": 0.43,
            "tempEqK": 210.0,
            "tempSurfK": 210.0,
            "orbitalPeriodDays": 686.98,
            "eccentricity": 0.0934,
            "esi": 0.697,
            "moons": 2,
            "atmosphere": "0.006 bar CO₂ (95%), N₂ (2.8%), Ar (2%)",
            "summary": "Orbits inside the Sun's outer Habitable Zone, but its small mass let its magnetosphere and thick atmosphere escape—leaving a −63 °C desert with polar ice.",
            "wikiTitle": "Mars",
            "learnMoreUrl": "https://science.nasa.gov/mars/",
        },
        {
            "id": "pl_ceres",
            "name": "Ceres (Dwarf Planet)",
            "habitability": "none",
            "planetClass": "dwarf_moon",
            "semiMajorAu": 2.769,
            "inclinationDeg": 10.59,
            "ascNodeDeg": 80.31,
            "argPeriDeg": 73.60,
            "earthDistLabel": "1.77 AU closest (~265 million km)",
            "radiusRe": 0.074,
            "massMe": 0.000157,
            "gravityG": 0.029,
            "densityGcm3": 2.162,
            "insolEarth": 0.13,
            "tempEqK": 168.0,
            "tempSurfK": 168.0,
            "orbitalPeriodDays": 1680.0,
            "eccentricity": 0.0758,
            "esi": 0.30,
            "moons": 0,
            "atmosphere": "Transient water vapor exosphere",
            "summary": "Largest body in the Asteroid Belt; NASA's Dawn mission found bright carbonate brine deposits suggesting past or residual subsurface liquid.",
            "wikiTitle": "Ceres_(dwarf_planet)",
            "learnMoreUrl": "https://science.nasa.gov/dwarf-planets/ceres/",
        },
        {
            "id": "pl_jupiter",
            "name": "Jupiter",
            "habitability": "none",
            "planetClass": "gas_giant",
            "semiMajorAu": 5.204,
            "inclinationDeg": 1.30,
            "ascNodeDeg": 100.46,
            "argPeriDeg": 273.87,
            "earthDistLabel": "4.20 AU closest (588–968 million km; ~33–54 light-min)",
            "radiusRe": 11.209,
            "massMe": 317.83,
            "gravityG": 2.528,
            "densityGcm3": 1.326,
            "insolEarth": 0.037,
            "tempEqK": 110.0,
            "tempSurfK": 165.0,
            "orbitalPeriodDays": 4332.59,
            "eccentricity": 0.0489,
            "esi": 0.12,
            "moons": 95,
            "atmosphere": "89.8% H₂, 10.2% He (1-bar cloud tops)",
            "summary": "Largest planet in the Solar System—no solid surface, crushing interior pressures, and intense radiation belts, though its moon Europa is a prime ocean world.",
            "wikiTitle": "Jupiter",
            "learnMoreUrl": "https://science.nasa.gov/jupiter/",
        },
        {
            "id": "pl_europa",
            "name": "Europa (Jupiter II)",
            "habitability": "ocean_moon",
            "planetClass": "dwarf_moon",
            "semiMajorAu": 5.204,
            "inclinationDeg": 1.30,
            "ascNodeDeg": 100.46,
            "argPeriDeg": 273.87,
            "earthDistLabel": "~4.20 AU closest (~628 million km average)",
            "radiusRe": 0.245,
            "massMe": 0.00804,
            "gravityG": 0.134,
            "densityGcm3": 3.013,
            "insolEarth": 0.037,
            "tempEqK": 102.0,
            "tempSurfK": 102.0,
            "orbitalPeriodDays": 3.55,
            "eccentricity": 0.0489,
            "esi": 0.26,
            "moons": 0,
            "atmosphere": "Tenuous molecular oxygen (O₂) exosphere",
            "summary": "Top Solar System astrobiology target: beneath a 15–25 km ice shell lies a global saltwater ocean heated by tidal flexing, containing twice Earth's liquid water.",
            "wikiTitle": "Europa_(moon)",
            "learnMoreUrl": "https://science.nasa.gov/jupiter/jupiter-moons/europa/",
        },
        {
            "id": "pl_saturn",
            "name": "Saturn",
            "habitability": "none",
            "planetClass": "gas_giant",
            "semiMajorAu": 9.583,
            "inclinationDeg": 2.49,
            "ascNodeDeg": 113.67,
            "argPeriDeg": 339.39,
            "earthDistLabel": "8.58 AU closest (1.20–1.66 billion km; ~67–92 light-min)",
            "radiusRe": 9.449,
            "massMe": 95.16,
            "gravityG": 1.065,
            "densityGcm3": 0.687,
            "insolEarth": 0.011,
            "tempEqK": 81.0,
            "tempSurfK": 134.0,
            "orbitalPeriodDays": 10759.22,
            "eccentricity": 0.0565,
            "esi": 0.10,
            "moons": 146,
            "atmosphere": "96.3% H₂, 3.25% He",
            "summary": "Ringed gas giant less dense than liquid water. Uninhabitable gas envelope, yet hosts potentially habitable moons Enceladus and Titan.",
            "wikiTitle": "Saturn",
            "learnMoreUrl": "https://science.nasa.gov/saturn/",
        },
        {
            "id": "pl_enceladus",
            "name": "Enceladus (Saturn II)",
            "habitability": "ocean_moon",
            "planetClass": "dwarf_moon",
            "semiMajorAu": 9.583,
            "inclinationDeg": 2.49,
            "ascNodeDeg": 113.67,
            "argPeriDeg": 339.39,
            "earthDistLabel": "~8.58 AU closest (~1.27 billion km)",
            "radiusRe": 0.0396,
            "massMe": 0.000018,
            "gravityG": 0.0115,
            "densityGcm3": 1.609,
            "insolEarth": 0.011,
            "tempEqK": 75.0,
            "tempSurfK": 75.0,
            "orbitalPeriodDays": 1.37,
            "eccentricity": 0.0565,
            "esi": 0.18,
            "moons": 0,
            "atmosphere": "Water-vapor plumes from south polar tiger stripes",
            "summary": "Cassini flew through its south polar geysers and detected liquid water, salts, organic molecules, and molecular hydrogen—direct evidence of seafloor hydrothermal vents.",
            "wikiTitle": "Enceladus",
            "learnMoreUrl": "https://science.nasa.gov/saturn/moons/enceladus/",
        },
        {
            "id": "pl_titan",
            "name": "Titan (Saturn VI)",
            "habitability": "ocean_moon",
            "planetClass": "dwarf_moon",
            "semiMajorAu": 9.583,
            "inclinationDeg": 2.49,
            "ascNodeDeg": 113.67,
            "argPeriDeg": 339.39,
            "earthDistLabel": "~8.58 AU closest (~1.2 billion km)",
            "radiusRe": 0.404,
            "massMe": 0.0225,
            "gravityG": 0.138,
            "densityGcm3": 1.880,
            "insolEarth": 0.011,
            "tempEqK": 94.0,
            "tempSurfK": 93.7,
            "orbitalPeriodDays": 15.95,
            "eccentricity": 0.0565,
            "esi": 0.24,
            "moons": 0,
            "atmosphere": "1.45 bar: 97% N₂, 2.7% CH₄ (dense organic haze)",
            "summary": "Only moon with a thick atmosphere and surface liquid lakes (liquid methane/ethane at −179 °C), plus a deep subsurface water-ammonia ocean.",
            "wikiTitle": "Titan_(moon)",
            "learnMoreUrl": "https://science.nasa.gov/saturn/moons/titan/",
        },
        {
            "id": "pl_uranus",
            "name": "Uranus",
            "habitability": "none",
            "planetClass": "sub_neptune",
            "semiMajorAu": 19.218,
            "inclinationDeg": 0.77,
            "ascNodeDeg": 74.01,
            "argPeriDeg": 96.99,
            "earthDistLabel": "18.2 AU closest (2.57–3.15 billion km; ~2.4–2.9 light-hr)",
            "radiusRe": 4.007,
            "massMe": 14.54,
            "gravityG": 0.905,
            "densityGcm3": 1.270,
            "insolEarth": 0.0027,
            "tempEqK": 58.0,
            "tempSurfK": 76.0,
            "orbitalPeriodDays": 30688.5,
            "eccentricity": 0.0457,
            "esi": 0.14,
            "moons": 28,
            "atmosphere": "82.5% H₂, 15.2% He, 2.3% CH₄",
            "summary": "Ice giant tilted 97.8° on its side with a mantle of superionic water, ammonia, and methane ices; coldest planetary atmosphere (−224 °C minimum).",
            "wikiTitle": "Uranus",
            "learnMoreUrl": "https://science.nasa.gov/uranus/",
        },
        {
            "id": "pl_neptune",
            "name": "Neptune",
            "habitability": "none",
            "planetClass": "sub_neptune",
            "semiMajorAu": 30.11,
            "inclinationDeg": 1.77,
            "ascNodeDeg": 131.78,
            "argPeriDeg": 273.19,
            "earthDistLabel": "29.1 AU closest (4.31–4.69 billion km; ~4.0–4.3 light-hr)",
            "radiusRe": 3.883,
            "massMe": 17.15,
            "gravityG": 1.137,
            "densityGcm3": 1.638,
            "insolEarth": 0.0011,
            "tempEqK": 47.0,
            "tempSurfK": 72.0,
            "orbitalPeriodDays": 60195.0,
            "eccentricity": 0.0113,
            "esi": 0.14,
            "moons": 16,
            "atmosphere": "80% H₂, 19% He, 1.5% CH₄",
            "summary": "Outermost ice giant swept by supersonic winds up to 2,100 km/h. Serves as our Solar System's archetype for sub-Neptune exoplanets.",
            "wikiTitle": "Neptune",
            "learnMoreUrl": "https://science.nasa.gov/neptune/",
        },
        {
            "id": "pl_pluto",
            "name": "Pluto (Dwarf Planet)",
            "habitability": "none",
            "planetClass": "dwarf_moon",
            "semiMajorAu": 39.48,
            "inclinationDeg": 17.16,
            "ascNodeDeg": 110.30,
            "argPeriDeg": 113.83,
            "earthDistLabel": "28.7–50.3 AU (~4.28–7.5 billion km)",
            "radiusRe": 0.186,
            "massMe": 0.00218,
            "gravityG": 0.063,
            "densityGcm3": 1.854,
            "insolEarth": 0.00064,
            "tempEqK": 44.0,
            "tempSurfK": 44.0,
            "orbitalPeriodDays": 90560.0,
            "eccentricity": 0.2488,
            "esi": 0.22,
            "moons": 5,
            "atmosphere": "Tenuous N₂ with traces of CH₄ and CO",
            "summary": "Kuiper Belt dwarf planet imaged by New Horizons, revealing nitrogen glaciers (Sputnik Planitia) and possible deep subsurface water.",
            "wikiTitle": "Pluto",
            "learnMoreUrl": "https://science.nasa.gov/dwarf-planets/pluto/",
        },
    ]

    planets: list[dict[str, Any]] = []
    for b in bodies:
        planets.append(
            {
                "id": b["id"],
                "type": "planet",
                "name": b["name"],
                "starId": "star_sun",
                "starName": "The Sun (Sol)",
                "galaxyId": "gal_milky_way",
                "distanceLy": 0.0,
                "distancePc": 0.0,
                "earthDistLabel": b["earthDistLabel"],
                "habitability": b["habitability"],
                "planetClass": b["planetClass"],
                "esi": b["esi"],
                "radiusRe": b["radiusRe"],
                "massMe": b["massMe"],
                "gravityG": b["gravityG"],
                "densityGcm3": b["densityGcm3"],
                "insolEarth": b["insolEarth"],
                "tempEqK": b["tempEqK"],
                "tempSurfK": b["tempSurfK"],
                "semiMajorAu": b["semiMajorAu"],
                "inclinationDeg": b.get("inclinationDeg", 0.0),
                "ascNodeDeg": b.get("ascNodeDeg", 0.0),
                "argPeriDeg": b.get("argPeriDeg", 0.0),
                "orbitalPeriodDays": b["orbitalPeriodDays"],
                "eccentricity": b["eccentricity"],
                "discoveryMethod": "Solar System (Direct Observation)",
                "discoveryBucket": "solar_system",
                "discoveryYear": None,
                "discoveryFacility": "Ancient / Spacecraft Missions",
                "catalogSource": "NASA Planetary Fact Sheet",
                "atmosphere": b["atmosphere"],
                "moons": b["moons"],
                "tidalLock": False,
                "summary": b["summary"],
                "methodologyNote": (
                    "Direct spacecraft flybys, orbiters, landers, and rovers (NASA Planetary Fact Sheet). "
                    + (
                        "Earth is the 1.00 ESI reference standard for human habitability."
                        if b["id"] == "pl_earth"
                        else "Ocean moons are heated by tidal flexing rather than sunlight."
                        if b["habitability"] == "ocean_moon"
                        else "Evaluated directly via in-situ and remote-sensing missions."
                    )
                ),
                "wikiTitle": b["wikiTitle"],
                "learnMoreUrl": b["learnMoreUrl"],
                "secondaryUrl": f"https://en.wikipedia.org/wiki/{b['wikiTitle']}",
            }
        )
    return sun, planets


def build_curated_nearby_and_landmark_stars() -> list[dict[str, Any]]:
    """Nearby star systems (<12 ly) without confirmed exoplanets (or binary companions) + iconic spectral landmarks."""
    specs = [
        # Alpha Centauri A & B (closest Sun-like stars at 4.37 ly)
        ("Alpha Centauri A", 4.37, 219.9021, -60.8340, "G2V", 5790, 1.217, 1.079, 1.519, 5.3, "Centaurus", True, True,
         "Alpha_Centauri", "The primary star of our nearest stellar system—a G2V yellow dwarf remarkably similar to our Sun, orbiting Alpha Centauri B every 79.9 years."),
        ("Alpha Centauri B", 4.37, 219.8961, -60.8375, "K1V", 5260, 0.859, 0.909, 0.500, 5.3, "Centaurus", True, True,
         "Alpha_Centauri", "An orange dwarf companion to Alpha Centauri A in the closest star system to Earth. K-dwarf stars have quieter flare profiles and longer lifespans than the Sun."),
        # Luhman 16 AB
        ("Luhman 16 AB", 6.50, 162.308, -53.319, "L7.5 + T0.5", 1350, 0.085, 0.032, 0.000022, 0.5, "Vela", True, False,
         "Luhman_16", "Closest known brown dwarf system to Earth—a binary pair of substellar 'failed stars' unable to sustain hydrogen fusion, showing banded cloud weather."),
        # WISE 0855-0714
        ("WISE 0855−0714", 7.43, 133.79, -7.24, "Y2", 250, 0.09, 0.005, 0.0000001, 2.0, "Hydra", True, False,
         "WISE_0855%E2%88%920714", "The coldest known brown dwarf in our immediate neighborhood (~−48 °C to −13 °C), resembling a free-floating Jupiter-class object."),
        # Wolf 359
        ("Wolf 359", 7.86, 164.120, 7.014, "M6V", 2800, 0.144, 0.110, 0.00106, 0.3, "Leo", True, False,
         "Wolf_359", "One of the faintest and lowest-mass red dwarfs near Earth—an active flare star that cannot be seen with the naked eye despite being only 7.86 light-years away."),
        # Sirius A & B
        ("Sirius A", 8.60, 101.287, -16.716, "A1V", 9940, 1.711, 2.063, 25.4, 0.24, "Canis Major", True, False,
         "Sirius", "Brightest star in Earth's night sky. An A1V blue-white main-sequence star emitting 25× the Sun's luminosity, pushing its habitable zone out to ~5 AU."),
        ("Sirius B", 8.60, 101.287, -16.716, "DA2 (White Dwarf)", 25200, 0.0084, 1.018, 0.056, 0.24, "Canis Major", True, False,
         "Sirius", "Earth-sized degenerate carbon-oxygen white dwarf orbiting Sirius A every 50.1 years—the remnant core of a once-massive star."),
        # Luyten 726-8 AB (UV Ceti)
        ("Luyten 726-8 AB (UV Ceti)", 8.73, 24.754, -17.950, "M5.5V + M6V", 2700, 0.14, 0.10, 0.0006, 1.0, "Cetus", True, False,
         "Luyten_726-8", "Nearby binary red dwarf pair famous for extreme magnetic flare eruptions (the archetype UV Ceti flare variable)."),
        # Ross 154
        ("Ross 154", 9.70, 282.456, -23.836, "M3.5V", 3340, 0.21, 0.18, 0.0038, 1.0, "Sagittarius", True, False,
         "Ross_154", "A young, magnetically active nearby red dwarf flare star in Sagittarius, less than 10 light-years from Earth."),
        # 61 Cygni A
        ("61 Cygni A", 11.40, 316.725, 38.749, "K5V", 4526, 0.665, 0.70, 0.153, 6.1, "Cygnus", True, False,
         "61_Cygni", "Historic 'Bessel's Star'—the first star ever to have its distance measured by parallax (1838). A binary K-dwarf system moving rapidly across our sky."),
        # Procyon A & B
        ("Procyon A", 11.46, 114.825, 5.225, "F5IV-V", 6530, 2.048, 1.499, 6.93, 1.87, "Canis Minor", True, False,
         "Procyon", "Closest F-type subgiant star to Earth and 8th brightest star in our night sky, paired with white dwarf Procyon B."),
        ("Procyon B", 11.46, 114.825, 5.225, "DQZ (White Dwarf)", 7740, 0.0123, 0.602, 0.00055, 1.87, "Canis Minor", True, False,
         "Procyon", "Faint white dwarf companion to Procyon A, orbiting at ~15 AU every 40.8 years."),
        # Spectral-class reference landmarks (to represent O, B, A, F, G, K, M across the Milky Way)
        ("Altair", 16.73, 297.696, 8.868, "A7V", 7550, 1.82, 1.86, 10.6, 1.2, "Aquila", False, False,
         "Altair", "Rapidly spinning A-type star (rotates in ~8.9 hours, flattening its poles) just 16.7 light-years from Earth."),
        ("Vega", 25.04, 279.235, 38.784, "A0V", 9602, 2.362, 2.135, 40.12, 0.45, "Lyra", False, False,
         "Vega", "Photometric benchmark star for zero apparent magnitude, encircled by a large dusty debris disk studied by JWST."),
        ("Arcturus", 36.7, 213.915, 19.182, "K1.5III (Red Giant)", 4286, 25.4, 1.08, 170.0, 7.1, "Boötes", False, False,
         "Arcturus", "Brightest star in the northern celestial hemisphere—an ancient K-type red giant showing what our Sun's future giant phase will resemble."),
        ("Spica", 250.0, 201.298, -11.161, "B1III-IV", 25300, 7.47, 11.43, 20512.0, 0.0125, "Virgo", False, False,
         "Spica", "Massive, scorching blue-white B-type binary star emitting 20,500× the Sun's luminosity; destined to end in a core-collapse supernova."),
        ("Betelgeuse", 548.0, 88.793, 7.407, "M1-2 Ia-ab (Supergiant)", 3600, 764.0, 16.5, 126000.0, 0.01, "Orion", False, False,
         "Betelgeuse", "Iconic red supergiant in Orion over 700× wider than the Sun—if placed at the Solar System center, it would engulf Mars and reach the asteroid belt."),
        ("Rigel", 863.0, 78.634, -8.202, "B8Ia (Blue Supergiant)", 12100, 78.9, 21.0, 120000.0, 0.008, "Orion", False, False,
         "Rigel", "Luminous blue supergiant in Orion radiating 120,000× the Sun's total power."),
        ("Theta¹ Orionis C (O-Type Benchmark)", 1344.0, 83.819, -5.390, "O6Vp", 39000, 10.6, 33.0, 204000.0, 0.0025, "Orion", False, False,
         "Theta1_Orionis_C", "Massive O-type main-sequence star powering the Orion Nebula's glow. Its fierce UV radiation photoevaporates nearby protoplanetary disks."),
    ]

    out = []
    for (
        name, d_ly, ra, dec, sp, teff, rad, mass, lum, age, const, is_nearby, is_landmark, wiki, summary
    ) in specs:
        glon, glat = ra_dec_to_galactic(ra, dec)
        hz = compute_hz_au(lum, teff)
        out.append(
            {
                "id": "star_" + slugify(name),
                "type": "star",
                "name": name,
                "galaxyId": "gal_milky_way",
                "distanceLy": round(d_ly, 3),
                "distancePc": round(d_ly / PC_TO_LY, 4),
                "glon": glon,
                "glat": glat,
                "ra": ra,
                "dec": dec,
                "spectralType": sp,
                "spectralBucket": spectral_bucket(sp, teff),
                "teffK": float(teff),
                "radiusSolar": rad,
                "massSolar": mass,
                "luminositySolar": lum,
                "ageGyr": age,
                "constellation": const,
                "hzConMinAu": hz["conMin"],
                "hzConMaxAu": hz["conMax"],
                "hzOptMinAu": hz["optMin"],
                "hzOptMaxAu": hz["optMax"],
                "isSolarSystem": False,
                "isNearby": is_nearby,
                "summary": summary,
                "wikiTitle": wiki,
                "learnMoreUrl": f"https://simbad.cds.unistra.fr/simbad/sim-id?Ident={urllib.parse.quote(name.split(' (')[0])}",
                "secondaryUrl": f"https://en.wikipedia.org/wiki/{wiki}",
            }
        )
    return out


# Famous exoplanets with curated Wikipedia articles / NASA artist concepts
EXOPLANET_WIKI_MAP: dict[str, str] = {
    "Proxima Cen b": "Proxima_Centauri_b",
    "Proxima Cen d": "Proxima_Centauri_d",
    "TRAPPIST-1 d": "TRAPPIST-1d",
    "TRAPPIST-1 e": "TRAPPIST-1e",
    "TRAPPIST-1 f": "TRAPPIST-1f",
    "TRAPPIST-1 g": "TRAPPIST-1g",
    "TRAPPIST-1 b": "TRAPPIST-1b",
    "TRAPPIST-1 c": "TRAPPIST-1c",
    "TRAPPIST-1 h": "TRAPPIST-1h",
    "Kepler-186 f": "Kepler-186f",
    "Kepler-452 b": "Kepler-452b",
    "Kepler-442 b": "Kepler-442b",
    "Kepler-62 f": "Kepler-62f",
    "Kepler-62 e": "Kepler-62e",
    "Kepler-22 b": "Kepler-22b",
    "Kepler-1649 c": "Kepler-1649c",
    "Kepler-296 e": "Kepler-296e",
    "Kepler-296 f": "Kepler-296f",
    "Kepler-440 b": "Kepler-440b",
    "Kepler-438 b": "Kepler-438b",
    "Kepler-1229 b": "Kepler-1229b",
    "Kepler-1410 b": "Kepler-1410b",
    "Kepler-1544 b": "Kepler-1544b",
    "Kepler-283 c": "Kepler-283c",
    "TOI-700 d": "TOI-700_d",
    "TOI-700 e": "TOI-700_e",
    "K2-18 b": "K2-18b",
    "LHS 1140 b": "LHS_1140_b",
    "Teegarden's Star b": "Teegarden's_Star_b",
    "Teegarden's Star c": "Teegarden's_Star_c",
    "Ross 128 b": "Ross_128_b",
    "Wolf 1061 c": "Wolf_1061c",
    "Wolf 1069 b": "Wolf_1069_b",
    "GJ 667 C c": "Gliese_667_Cc",
    "GJ 667 C e": "Gliese_667_Ce",
    "GJ 667 C f": "Gliese_667_Cf",
    "GJ 273 b": "Luyten_b",
    "GJ 1061 c": "Gliese_1061_c",
    "GJ 1061 d": "Gliese_1061_d",
    "GJ 1002 b": "Gliese_1002_b",
    "GJ 1002 c": "Gliese_1002_c",
    "GJ 357 d": "Gliese_357_d",
    "GJ 180 c": "Gliese_180_c",
    "GJ 163 c": "Gliese_163_c",
    "Gliese 12 b": "Gliese_12_b",
    "tau Cet e": "Tau_Ceti_e",
    "tau Cet f": "Tau_Ceti_f",
    "Barnard's Star b": "Barnard's_Star_b",
    "K2-72 e": "K2-72e",
    "LP 890-9 c": "LP_890-9_c",
}

STAR_WIKI_MAP: dict[str, str] = {
    "Proxima Centauri": "Proxima_Centauri",
    "Barnard's Star": "Barnard%27s_Star",
    "Lalande 21185": "Lalande_21185",
    "Epsilon Eridani": "Epsilon_Eridani",
    "Tau Ceti": "Tau_Ceti",
    "TRAPPIST-1": "TRAPPIST-1",
    "Teegarden's Star": "Teegarden%27s_Star",
    "Ross 128": "Ross_128",
    "Luyten's Star (GJ 273)": "Luyten%27s_Star",
    "Lacaille 9352 (GJ 887)": "Lacaille_9352",
    "Groombridge 34 A (GJ 15 A)": "Groombridge_34",
    "Epsilon Indi A": "Epsilon_Indi",
    "Kepler-186": "Kepler-186",
    "Kepler-452": "Kepler-452",
    "Kepler-442": "Kepler-442",
    "Kepler-62": "Kepler-62",
    "TOI-700": "TOI-700",
    "K2-18": "K2-18",
    "LHS 1140": "LHS_1140",
    "Gliese 667 C": "Gliese_667",
    "Wolf 1061": "Wolf_1061",
    "Wolf 1069": "Wolf_1069",
    "82 G. Eridani (HD 20794)": "82_G._Eridani",
}


def nasa_science_exoplanet_url(pl_name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", pl_name.lower()).strip("-")
    return f"https://science.nasa.gov/exoplanet-catalog/{slug}/"


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_dir = os.path.join(root, "data")
    os.makedirs(data_dir, exist_ok=True)

    print("1. Fetching PHL Habitable Worlds Catalog (hwc.csv)...")
    hwc_text = http_get_text(PHL_CSV_URL, timeout=30)
    hwc_rows = list(csv.DictReader(io.StringIO(hwc_text)))
    hwc_hab = [r for r in hwc_rows if r.get("P_HABITABLE") in {"1", "2"}]
    hwc_by_name: dict[str, dict[str, str]] = {r["P_NAME"].strip(): r for r in hwc_hab}
    hwc_host_names = sorted({r["S_NAME"].strip() for r in hwc_hab})
    print(f"   PHL HWC total rows: {len(hwc_rows)} | Conservative: {sum(r['P_HABITABLE']=='1' for r in hwc_hab)} | Optimistic: {sum(r['P_HABITABLE']=='2' for r in hwc_hab)}")

    print("2. Querying NASA Exoplanet Archive (pscomppars)...")
    total_count_res = tap_query("select count(*) as cnt from pscomppars")
    total_nasa_confirmed = int(total_count_res[0]["cnt"])
    print(f"   NASA Exoplanet Archive total confirmed planets: {total_nasa_confirmed}")

    cols = (
        "pl_name,hostname,sy_snum,sy_pnum,discoverymethod,disc_year,disc_facility,"
        "pl_orbper,pl_orbsmax,pl_orbeccen,pl_rade,pl_bmasse,pl_insol,pl_eqt,"
        "st_spectype,st_teff,st_rad,st_mass,st_lum,st_age,sy_dist,ra,dec,glat,glon"
    )

    # Query A: Nearby systems (< 4.8 pc ~ 15.65 ly)
    nearby_nasa = tap_query(f"SELECT {cols} FROM pscomppars WHERE sy_dist <= 4.8")

    # Query B: Post-2024 discoveries potentially in HZ (wide net, filtered rigorously below)
    recent_nasa = tap_query(
        f"SELECT {cols} FROM pscomppars WHERE disc_year >= 2024 "
        "AND (pl_rade <= 2.6 OR pl_bmasse <= 10.5)"
    )

    # Query C: All PHL HWC host stars (to pull sibling planets + live NASA values + glon/glat)
    # Build safe IN list in batches
    all_target_hosts = sorted(
        set(hwc_host_names)
        | {r["hostname"] for r in nearby_nasa if r.get("hostname")}
        | {r["hostname"] for r in recent_nasa if r.get("hostname")}
    )
    host_rows: list[dict[str, Any]] = []
    batch_size = 45
    for i in range(0, len(all_target_hosts), batch_size):
        batch = all_target_hosts[i : i + batch_size]
        in_clause = ",".join("'" + h.replace("'", "''") + "'" for h in batch)
        host_rows.extend(tap_query(f"SELECT {cols} FROM pscomppars WHERE hostname IN ({in_clause})"))

    # Merge NASA rows by pl_name
    nasa_by_planet: dict[str, dict[str, Any]] = {}
    for row in nearby_nasa + recent_nasa + host_rows:
        pname = (row.get("pl_name") or "").strip()
        if pname:
            nasa_by_planet[pname] = row

    print(f"   Fetched {len(nasa_by_planet)} NASA planet records across target systems.")

    # Build stars dictionary keyed by canonical star name
    stars_map: dict[str, dict[str, Any]] = {}
    sun, solar_planets = build_solar_system()
    stars_map[sun["name"]] = sun

    for cs in build_curated_nearby_and_landmark_stars():
        stars_map[cs["name"]] = cs

    def ensure_star_from_sources(
        raw_host: str,
        nasa_row: dict[str, Any] | None,
        hwc_row: dict[str, str] | None,
    ) -> dict[str, Any]:
        cname = canonical_star_name(raw_host)
        if cname in stars_map:
            st = stars_map[cname]
            # Enrich missing NASA hostname metadata if available
            if nasa_row and not st.get("nasaHostname"):
                st["nasaHostname"] = nasa_row.get("hostname")
            return st

        # Distance in pc -> ly
        dist_pc = safe_float((nasa_row or {}).get("sy_dist")) or safe_float((hwc_row or {}).get("S_DISTANCE")) or 0.0
        dist_ly = round(dist_pc * PC_TO_LY, 3)

        ra = safe_float((nasa_row or {}).get("ra")) or safe_float((hwc_row or {}).get("S_RA"))
        dec = safe_float((nasa_row or {}).get("dec")) or safe_float((hwc_row or {}).get("S_DEC"))
        glon = safe_float((nasa_row or {}).get("glon"))
        glat = safe_float((nasa_row or {}).get("glat"))
        if (glon is None or glat is None) and ra is not None and dec is not None:
            glon, glat = ra_dec_to_galactic(ra, dec)

        teff = safe_float((nasa_row or {}).get("st_teff")) or safe_float((hwc_row or {}).get("S_TEMPERATURE"))
        rad = safe_float((nasa_row or {}).get("st_rad")) or safe_float((hwc_row or {}).get("S_RADIUS"))
        mass = safe_float((nasa_row or {}).get("st_mass")) or safe_float((hwc_row or {}).get("S_MASS"))
        st_lum_log = safe_float((nasa_row or {}).get("st_lum"))
        lum = (10.0 ** st_lum_log) if st_lum_log is not None else safe_float((hwc_row or {}).get("S_LUMINOSITY"))
        if lum is None and rad is not None and teff is not None:
            lum = (rad**2) * ((teff / 5778.0) ** 4)
        age = safe_float((nasa_row or {}).get("st_age")) or safe_float((hwc_row or {}).get("S_AGE"))

        sp = (nasa_row or {}).get("st_spectype") or (hwc_row or {}).get("S_TYPE") or ""
        sp = re.sub(r"&plusmn", "±", sp).strip()
        if not sp and hwc_row and hwc_row.get("S_TYPE_TEMP"):
            sp = hwc_row["S_TYPE_TEMP"]

        hz_con_min = safe_float((hwc_row or {}).get("S_HZ_CON_MIN"))
        hz_con_max = safe_float((hwc_row or {}).get("S_HZ_CON_MAX"))
        hz_opt_min = safe_float((hwc_row or {}).get("S_HZ_OPT_MIN"))
        hz_opt_max = safe_float((hwc_row or {}).get("S_HZ_OPT_MAX"))
        if hz_con_min is None:
            hz = compute_hz_au(lum, teff)
            hz_con_min, hz_con_max, hz_opt_min, hz_opt_max = hz["conMin"], hz["conMax"], hz["optMin"], hz["optMax"]

        nasa_host = (nasa_row or {}).get("hostname") or (hwc_row or {}).get("S_NAME") or raw_host
        constellation = (hwc_row or {}).get("S_CONSTELLATION") or None
        star_obj = {
            "id": "star_" + slugify(cname),
            "type": "star",
            "name": cname,
            "nasaHostname": nasa_host,
            "galaxyId": "gal_milky_way",
            "distanceLy": dist_ly,
            "distancePc": round(dist_pc, 4),
            "glon": round(glon, 4) if glon is not None else 0.0,
            "glat": round(glat, 4) if glat is not None else 0.0,
            "ra": ra,
            "dec": dec,
            "spectralType": sp or f"{spectral_bucket(sp, teff)}-type",
            "spectralBucket": spectral_bucket(sp, teff),
            "teffK": round(teff, 1) if teff is not None else None,
            "radiusSolar": round(rad, 4) if rad is not None else None,
            "massSolar": round(mass, 4) if mass is not None else None,
            "luminositySolar": round(lum, 6) if lum is not None else None,
            "ageGyr": round(age, 2) if age is not None else None,
            "constellation": constellation,
            "hzConMinAu": round(hz_con_min, 4) if hz_con_min is not None else None,
            "hzConMaxAu": round(hz_con_max, 4) if hz_con_max is not None else None,
            "hzOptMinAu": round(hz_opt_min, 4) if hz_opt_min is not None else None,
            "hzOptMaxAu": round(hz_opt_max, 4) if hz_opt_max is not None else None,
            "isSolarSystem": False,
            "isNearby": dist_ly <= 16.0,
            "summary": None,
            "wikiTitle": STAR_WIKI_MAP.get(cname),
            "learnMoreUrl": f"https://exoplanetarchive.ipac.caltech.edu/overview/{urllib.parse.quote(nasa_host)}",
            "secondaryUrl": (
                f"https://en.wikipedia.org/wiki/{STAR_WIKI_MAP[cname]}"
                if cname in STAR_WIKI_MAP
                else f"https://simbad.cds.unistra.fr/simbad/sim-id?Ident={urllib.parse.quote(nasa_host)}"
            ),
        }
        stars_map[cname] = star_obj
        return star_obj

    planets_by_name: dict[str, dict[str, Any]] = {}
    for sp in solar_planets:
        planets_by_name[sp["name"]] = sp

    # 3A. Add ALL 70 PHL Habitable Worlds Catalog candidates (exact PHL classification & ESI)
    for pname, hrow in hwc_by_name.items():
        nrow = nasa_by_planet.get(pname)
        raw_host = (nrow or {}).get("hostname") or hrow["S_NAME"]
        star_obj = ensure_star_from_sources(raw_host, nrow, hrow)

        hab_tier = "conservative" if hrow["P_HABITABLE"] == "1" else "optimistic"
        radius_re = safe_float(hrow.get("P_RADIUS")) or safe_float((nrow or {}).get("pl_rade"))
        mass_me = safe_float(hrow.get("P_MASS")) or safe_float((nrow or {}).get("pl_bmasse"))
        insol = safe_float(hrow.get("P_FLUX")) or safe_float((nrow or {}).get("pl_insol"))
        teq = safe_float(hrow.get("P_TEMP_EQUIL")) or safe_float((nrow or {}).get("pl_eqt"))
        tsurf = safe_float(hrow.get("P_TEMP_SURF"))
        grav = safe_float(hrow.get("P_GRAVITY"))
        if grav is None and mass_me is not None and radius_re is not None and radius_re > 0:
            grav = mass_me / (radius_re**2)
        dens = safe_float(hrow.get("P_DENSITY"))
        esi = safe_float(hrow.get("P_ESI"))
        sma = safe_float(hrow.get("P_SEMI_MAJOR_AXIS")) or safe_float((nrow or {}).get("pl_orbsmax"))
        per = safe_float(hrow.get("P_PERIOD")) or safe_float((nrow or {}).get("pl_orbper"))
        ecc = safe_float(hrow.get("P_ECCENTRICITY")) or safe_float((nrow or {}).get("pl_orbeccen"))
        tidal_lock_au = safe_float(hrow.get("S_TIDAL_LOCK"))
        tidal_locked = bool(tidal_lock_au is not None and sma is not None and sma <= tidal_lock_au)

        disc_method = (nrow or {}).get("discoverymethod") or hrow.get("P_DETECTION") or "Unknown"
        disc_year = safe_int((nrow or {}).get("disc_year")) or safe_int(hrow.get("P_YEAR"))
        disc_fac = (nrow or {}).get("disc_facility") or hrow.get("P_DISCOVERY_FACILITY") or ""
        nasa_host = (nrow or {}).get("hostname") or hrow["S_NAME"]

        p_obj = {
            "id": "pl_" + slugify(pname),
            "type": "planet",
            "name": pname,
            "starId": star_obj["id"],
            "starName": star_obj["name"],
            "galaxyId": "gal_milky_way",
            "distanceLy": star_obj["distanceLy"],
            "distancePc": star_obj["distancePc"],
            "earthDistLabel": f"{star_obj['distanceLy']:,.2f} ly ({star_obj['distancePc']:,.2f} pc)",
            "habitability": hab_tier,
            "planetClass": planet_class_from_metrics(radius_re, mass_me, hrow.get("P_TYPE")),
            "esi": round(esi, 3) if esi is not None else compute_esi(radius_re, insol),
            "radiusRe": round(radius_re, 3) if radius_re is not None else None,
            "massMe": round(mass_me, 3) if mass_me is not None else None,
            "gravityG": round(grav, 3) if grav is not None else None,
            "densityGcm3": round(dens, 3) if dens is not None else None,
            "insolEarth": round(insol, 3) if insol is not None else None,
            "tempEqK": round(teq, 1) if teq is not None else None,
            "tempSurfK": round(tsurf, 1) if tsurf is not None else None,
            "semiMajorAu": round(sma, 5) if sma is not None else None,
            "orbitalPeriodDays": round(per, 3) if per is not None else None,
            "eccentricity": round(ecc, 4) if ecc is not None else None,
            "discoveryMethod": disc_method,
            "discoveryBucket": discovery_bucket(disc_method),
            "discoveryYear": disc_year,
            "discoveryFacility": disc_fac,
            "catalogSource": f"PHL HWC ({'Conservative' if hab_tier == 'conservative' else 'Optimistic'})",
            "tidalLock": tidal_locked,
            "wikiTitle": EXOPLANET_WIKI_MAP.get(pname),
            "learnMoreUrl": f"https://exoplanetarchive.ipac.caltech.edu/overview/{urllib.parse.quote(nasa_host)}",
            "secondaryUrl": (
                f"https://en.wikipedia.org/wiki/{EXOPLANET_WIKI_MAP[pname]}"
                if pname in EXOPLANET_WIKI_MAP
                else "https://phl.upr.edu/hwc"
            ),
            "methodologyNote": (
                f"Classified in the PHL Habitable Worlds Catalog ({hab_tier.title()} Sample). "
                f"Detected via {disc_method} ({disc_year}); orbits at {round(sma, 4) if sma else '?'} AU "
                f"receiving {round(insol, 2) if insol else '?'}× Earth's stellar flux."
            ),
        }
        planets_by_name[pname] = p_obj

    # 3B. Add post-March-2024 NASA discoveries + sibling planets + nearby system planets
    post_2024_hab_count = 0
    for pname, nrow in nasa_by_planet.items():
        if pname in planets_by_name:
            continue
        raw_host = (nrow.get("hostname") or "").strip()
        if not raw_host:
            continue

        dist_pc = safe_float(nrow.get("sy_dist")) or 99999.0
        disc_year = safe_int(nrow.get("disc_year")) or 0
        teff = safe_float(nrow.get("st_teff"))
        rad_s = safe_float(nrow.get("st_rad"))
        st_lum_log = safe_float(nrow.get("st_lum"))
        lum = (10.0 ** st_lum_log) if st_lum_log is not None else None
        if lum is None and rad_s is not None and teff is not None:
            lum = (rad_s**2) * ((teff / 5778.0) ** 4)

        sma = safe_float(nrow.get("pl_orbsmax"))
        insol = safe_float(nrow.get("pl_insol"))
        if insol is None and lum is not None and sma is not None and sma > 0:
            insol = lum / (sma**2)

        radius_re = safe_float(nrow.get("pl_rade"))
        mass_me = safe_float(nrow.get("pl_bmasse"))

        # Check if this is a post-2024 potentially habitable candidate
        hab_tier = "none"
        if disc_year >= 2024:
            hab_tier = classify_kopparapu_habitability(teff, insol, radius_re, mass_me)

        # Include if: habitable post-2024 OR nearby (<4.8 pc) OR sibling of a mapped star
        cname = canonical_star_name(raw_host)
        is_sibling_of_mapped_star = cname in stars_map
        is_nearby_planet = dist_pc <= 4.8
        if hab_tier == "none" and not is_sibling_of_mapped_star and not is_nearby_planet:
            continue

        if hab_tier in {"conservative", "optimistic"}:
            post_2024_hab_count += 1

        star_obj = ensure_star_from_sources(raw_host, nrow, None)
        teq = safe_float(nrow.get("pl_eqt"))
        tsurf = (teq + 33.0) if teq is not None else None  # Earth-like 33 K greenhouse estimate
        grav = (mass_me / (radius_re**2)) if (mass_me is not None and radius_re is not None and radius_re > 0) else None
        per = safe_float(nrow.get("pl_orbper"))
        ecc = safe_float(nrow.get("pl_orbeccen"))
        esi = compute_esi(radius_re, insol)
        disc_method = nrow.get("discoverymethod") or "Unknown"
        disc_fac = nrow.get("disc_facility") or ""

        # Approximate tidal lock limit (~0.4 * L^0.16 AU rough rule or stellar mass scaled)
        tidal_locked = bool(star_obj.get("spectralBucket") == "M" and sma is not None and sma < 0.35)

        source_label = (
            f"NASA Archive {disc_year} (Kopparapu {hab_tier.title()})"
            if hab_tier in {"conservative", "optimistic"}
            else "NASA Exoplanet Archive (Confirmed)"
        )
        meth_note = (
            f"Confirmed in NASA Exoplanet Archive ({disc_year}, {disc_method}); evaluated using Kopparapu et al. (2014) "
            f"habitable zone boundaries and PHL rocky radius/mass thresholds."
            if hab_tier in {"conservative", "optimistic"}
            else f"Confirmed planet in NASA Exoplanet Archive ({disc_year}, {disc_method}). Included as part of the {star_obj['name']} system."
        )

        planets_by_name[pname] = {
            "id": "pl_" + slugify(pname),
            "type": "planet",
            "name": pname,
            "starId": star_obj["id"],
            "starName": star_obj["name"],
            "galaxyId": "gal_milky_way",
            "distanceLy": star_obj["distanceLy"],
            "distancePc": star_obj["distancePc"],
            "earthDistLabel": f"{star_obj['distanceLy']:,.2f} ly ({star_obj['distancePc']:,.2f} pc)",
            "habitability": hab_tier,
            "planetClass": planet_class_from_metrics(radius_re, mass_me),
            "esi": esi,
            "radiusRe": round(radius_re, 3) if radius_re is not None else None,
            "massMe": round(mass_me, 3) if mass_me is not None else None,
            "gravityG": round(grav, 3) if grav is not None else None,
            "densityGcm3": None,
            "insolEarth": round(insol, 3) if insol is not None else None,
            "tempEqK": round(teq, 1) if teq is not None else None,
            "tempSurfK": round(tsurf, 1) if tsurf is not None else None,
            "tempSurfEstimated": True if tsurf is not None else False,
            "semiMajorAu": round(sma, 5) if sma is not None else None,
            "orbitalPeriodDays": round(per, 3) if per is not None else None,
            "eccentricity": round(ecc, 4) if ecc is not None else None,
            "discoveryMethod": disc_method,
            "discoveryBucket": discovery_bucket(disc_method),
            "discoveryYear": disc_year or None,
            "discoveryFacility": disc_fac,
            "catalogSource": source_label,
            "tidalLock": tidal_locked,
            "wikiTitle": EXOPLANET_WIKI_MAP.get(pname),
            "learnMoreUrl": f"https://exoplanetarchive.ipac.caltech.edu/overview/{urllib.parse.quote(raw_host)}",
            "secondaryUrl": (
                f"https://en.wikipedia.org/wiki/{EXOPLANET_WIKI_MAP[pname]}"
                if pname in EXOPLANET_WIKI_MAP
                else nasa_science_exoplanet_url(pname)
            ),
            "methodologyNote": meth_note,
        }

    # 3C. Add notable unconfirmed extragalactic exoplanet candidates (for Whirlpool M51 & Andromeda M31)
    extragalactic_stars = [
        {
            "id": "star_m51_uls_1",
            "type": "star",
            "name": "M51-ULS-1 (X-ray Binary)",
            "galaxyId": "gal_whirlpool",
            "distanceLy": 28000000.0,
            "distancePc": 8584839.0,
            "glon": 104.85,
            "glat": 68.56,
            "spectralType": "High-Mass X-ray Binary (BH/NS + B/A Supergiant)",
            "spectralBucket": "B",
            "teffK": 12000.0,
            "radiusSolar": 20.0,
            "massSolar": 20.0,
            "luminositySolar": 100000.0,
            "ageGyr": 0.02,
            "constellation": "Canes Venatici (in M51)",
            "isSolarSystem": False,
            "isNearby": False,
            "summary": "Luminous X-ray binary inside the Whirlpool Galaxy (M51). In 2021, Chandra detected a 3-hour X-ray eclipse consistent with a Saturn-sized planet candidate.",
            "learnMoreUrl": "https://science.nasa.gov/universe/exoplanets/chandra-sees-evidence-for-possible-planet-in-another-galaxy/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/M51-ULS-1b",
        },
        {
            "id": "star_pa_99_n2",
            "type": "star",
            "name": "PA-99-N2 Lens Star (M31)",
            "galaxyId": "gal_andromeda",
            "distanceLy": 2537000.0,
            "distancePc": 777848.0,
            "glon": 121.17,
            "glat": -21.57,
            "spectralType": "M/K Halo Star (M31)",
            "spectralBucket": "K",
            "teffK": 4500.0,
            "radiusSolar": 0.7,
            "massSolar": 0.5,
            "luminositySolar": 0.15,
            "ageGyr": 8.0,
            "constellation": "Andromeda (in M31)",
            "isSolarSystem": False,
            "isNearby": False,
            "summary": "Microlensing host star in the Andromeda Galaxy (M31) flagged in 1999 as potentially harboring a ~6.3 Jupiter-mass companion.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/PA-99-N2",
            "secondaryUrl": "https://science.nasa.gov/universe/exoplanets/",
        },
        {
            "id": "star_q0957_lens",
            "type": "star",
            "name": "Q0957+561 Lens Halo (YGKOW G1)",
            "galaxyId": "gal_q0957",
            "distanceLy": 3700000000.0,
            "distancePc": 1134425158.0,
            "glon": 158.14,
            "glat": 47.76,
            "spectralType": "Elliptical Galaxy Halo Star (G/K)",
            "spectralBucket": "G",
            "teffK": 5200.0,
            "radiusSolar": 0.9,
            "massSolar": 0.85,
            "luminositySolar": 0.6,
            "ageGyr": 9.0,
            "constellation": "Ursa Major (in YGKOW G1)",
            "isSolarSystem": False,
            "isNearby": False,
            "summary": "Stellar lens inside the Twin Quasar gravitational lens galaxy (3.7 billion ly away) studied by Schild (1996) for planetary microlensing anomalies.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Twin_Quasar",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
        },
        {
            "id": "star_rxj1131_halo",
            "type": "star",
            "name": "RX J1131−1231 Lensing Halo",
            "galaxyId": "gal_rxj1131",
            "distanceLy": 3800000000.0,
            "distancePc": 1165085296.0,
            "glon": 272.64,
            "glat": 45.65,
            "spectralType": "Elliptical Galaxy Stellar Halo",
            "spectralBucket": "K",
            "teffK": 4600.0,
            "radiusSolar": 0.8,
            "massSolar": 0.7,
            "luminositySolar": 0.3,
            "ageGyr": 9.5,
            "constellation": "Crater (in RX J1131−1231)",
            "isSolarSystem": False,
            "isNearby": False,
            "summary": "Foreground elliptical lensing galaxy at 3.8 billion ly where Chandra X-ray microlensing revealed a vast population of unbound planets.",
            "learnMoreUrl": "https://chandra.harvard.edu/press/18_releases/press_020218.html",
            "secondaryUrl": "https://en.wikipedia.org/wiki/RX_J1131-1231",
        },
        {
            "id": "star_q2237_bulge",
            "type": "star",
            "name": "Q2237+0305 Einstein Cross Lens Core",
            "galaxyId": "gal_q2237",
            "distanceLy": 400000000.0,
            "distancePc": 122640557.0,
            "glon": 79.11,
            "glat": -46.63,
            "spectralType": "Spiral Bulge Stellar Lens (G/K)",
            "spectralBucket": "K",
            "teffK": 4700.0,
            "radiusSolar": 1.0,
            "massSolar": 0.9,
            "luminositySolar": 0.7,
            "ageGyr": 8.5,
            "constellation": "Pegasus (in Q2237+0305)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Einstein_Cross",
            "summary": "Central bulge of Huchra's Lens galaxy (~400 million ly), whose stars and compact objects microlens the four Einstein Cross quasar images.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Einstein_Cross",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
        },
        {
            "id": "star_r136a1",
            "type": "star",
            "name": "R136a1 (Tarantula Super-Star)",
            "galaxyId": "gal_lmc",
            "distanceLy": 163000.0,
            "distancePc": 49976.0,
            "glon": 279.47,
            "glat": -31.67,
            "spectralType": "WN5h (Wolf-Rayet Hypergiant)",
            "spectralBucket": "O",
            "teffK": 46000.0,
            "radiusSolar": 42.0,
            "massSolar": 200.0,
            "luminositySolar": 4700000.0,
            "ageGyr": 0.001,
            "constellation": "Dorado (in LMC)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "R136a1",
            "summary": "One of the most massive and luminous stars known (~200–300 solar masses, ~4.7 million L☉), blazing inside the Tarantula Nebula in the Large Magellanic Cloud.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/R136a1",
            "secondaryUrl": "https://science.nasa.gov/mission/hubble/",
        },
        {
            "id": "star_sn1987a",
            "type": "star",
            "name": "SN 1987A (Supernova Remnant)",
            "galaxyId": "gal_lmc",
            "distanceLy": 168000.0,
            "distancePc": 51509.0,
            "glon": 279.70,
            "glat": -31.94,
            "spectralType": "B3 I (Blue Supergiant Remnant)",
            "spectralBucket": "B",
            "teffK": 16000.0,
            "radiusSolar": 40.0,
            "massSolar": 18.0,
            "luminositySolar": 100000.0,
            "ageGyr": 0.01,
            "constellation": "Dorado (in LMC)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "SN_1987A",
            "summary": "Famous 1987 core-collapse supernova in the Large Magellanic Cloud—the closest observed supernova since the invention of the telescope.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/SN_1987A",
            "secondaryUrl": "https://science.nasa.gov/mission/webb/",
        },
        {
            "id": "star_ngc346",
            "type": "star",
            "name": "NGC 346 (Young Star Cluster)",
            "galaxyId": "gal_smc",
            "distanceLy": 200000.0,
            "distancePc": 61320.0,
            "glon": 302.11,
            "glat": -44.94,
            "spectralType": "Open Cluster of Hot O/B Stars",
            "spectralBucket": "O",
            "teffK": 35000.0,
            "radiusSolar": 50.0,
            "massSolar": 50000.0,
            "luminositySolar": 2000000.0,
            "ageGyr": 0.003,
            "constellation": "Tucana (in SMC)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "NGC_346",
            "summary": "Brightest star-forming region in the Small Magellanic Cloud, where JWST observed dusty protoplanetary disks in a low-metallicity dwarf galaxy.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/NGC_346",
            "secondaryUrl": "https://science.nasa.gov/mission/webb/",
        },
        {
            "id": "star_m33_x7",
            "type": "star",
            "name": "M33 X-7 (O-Star + Black Hole Binary)",
            "galaxyId": "gal_triangulum",
            "distanceLy": 2730000.0,
            "distancePc": 837022.0,
            "glon": 133.61,
            "glat": -31.33,
            "spectralType": "O7 III + ~15.6 M☉ Black Hole",
            "spectralBucket": "O",
            "teffK": 35000.0,
            "radiusSolar": 19.6,
            "massSolar": 70.0,
            "luminositySolar": 500000.0,
            "ageGyr": 0.004,
            "constellation": "Triangulum (in M33)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "M33_X-7",
            "summary": "Massive eclipsing X-ray binary in the Triangulum Galaxy (M33) pairing a ~70 solar-mass O-type star with a ~15.6 solar-mass black hole.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/M33_X-7",
            "secondaryUrl": "https://chandra.harvard.edu/",
        },
        {
            "id": "star_m54",
            "type": "star",
            "name": "Messier 54 (Sgr Dwarf Dense Core)",
            "galaxyId": "gal_sagittarius_dwarf",
            "distanceLy": 87400.0,
            "distancePc": 26797.0,
            "glon": 5.61,
            "glat": -14.09,
            "spectralType": "Dense Globular Cluster / Core",
            "spectralBucket": "G",
            "teffK": 5200.0,
            "radiusSolar": 150.0,
            "massSolar": 1600000.0,
            "luminositySolar": 850000.0,
            "ageGyr": 12.2,
            "constellation": "Sagittarius (in Sgr dSph)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Messier_54",
            "summary": "Extremely dense globular cluster sitting right at the core of the Sagittarius Dwarf Spheroidal Galaxy, containing over a million ancient stars.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Messier_54",
            "secondaryUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-54/",
        },
        {
            "id": "star_mayall_ii",
            "type": "star",
            "name": "Mayall II / G1 (Andromeda Cluster)",
            "galaxyId": "gal_andromeda",
            "distanceLy": 2540000.0,
            "distancePc": 778768.0,
            "glon": 121.42,
            "glat": -21.97,
            "spectralType": "Giant Globular Cluster / Stripped Core",
            "spectralBucket": "K",
            "teffK": 4800.0,
            "radiusSolar": 200.0,
            "massSolar": 10000000.0,
            "luminositySolar": 2000000.0,
            "ageGyr": 12.0,
            "constellation": "Andromeda (in M31)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Mayall_II",
            "summary": "Most massive globular cluster in the entire Local Group (~10 million solar masses), orbiting the Andromeda Galaxy halo and likely housing an intermediate-mass black hole.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Mayall_II",
            "secondaryUrl": "https://science.nasa.gov/mission/hubble/",
        },
        {
            "id": "star_hubble_v",
            "type": "star",
            "name": "Hubble V (Star-Forming Nebula)",
            "galaxyId": "gal_barnard",
            "distanceLy": 1630000.0,
            "distancePc": 499757.0,
            "glon": 25.34,
            "glat": -18.40,
            "spectralType": "Giant H II Region (Young O/B Stars)",
            "spectralBucket": "O",
            "teffK": 38000.0,
            "radiusSolar": 60.0,
            "massSolar": 10000.0,
            "luminositySolar": 300000.0,
            "ageGyr": 0.004,
            "constellation": "Sagittarius (in NGC 6822)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Barnard's_Galaxy",
            "summary": "Brilliant star-forming complex inside Barnard's Galaxy (NGC 6822), energized by dozens of hot young O- and B-type stars.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Barnard%27s_Galaxy",
            "secondaryUrl": "https://science.nasa.gov/mission/webb/",
        },
        {
            "id": "star_cen_a_core",
            "type": "star",
            "name": "Centaurus A Active Core (55M M☉ BH)",
            "galaxyId": "gal_centaurus_a",
            "distanceLy": 12000000.0,
            "distancePc": 3679216.0,
            "glon": 309.52,
            "glat": 19.42,
            "spectralType": "Active Galactic Nucleus + Starburst Ring",
            "spectralBucket": "G",
            "teffK": 6000.0,
            "radiusSolar": 500.0,
            "massSolar": 55000000.0,
            "luminositySolar": 1000000000.0,
            "ageGyr": 8.0,
            "constellation": "Centaurus (in NGC 5128)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Centaurus_A",
            "summary": "Relativistic-jet-launching supermassive black hole (~55 million solar masses) and surrounding dust-lane starburst ring at the heart of Centaurus A.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Centaurus_A",
            "secondaryUrl": "https://science.nasa.gov/universe/galaxies/",
        },
        {
            "id": "star_m104_core",
            "type": "star",
            "name": "Sombrero Core (1B M☉ Black Hole)",
            "galaxyId": "gal_sombrero",
            "distanceLy": 31100000.0,
            "distancePc": 9535303.0,
            "glon": 298.46,
            "glat": 51.15,
            "spectralType": "LINER Nucleus + Globular Halo",
            "spectralBucket": "K",
            "teffK": 4700.0,
            "radiusSolar": 1000.0,
            "massSolar": 1000000000.0,
            "luminositySolar": 5000000000.0,
            "ageGyr": 10.0,
            "constellation": "Virgo (in M104)",
            "isSolarSystem": False,
            "isNearby": False,
            "isLandmark": True,
            "wikiTitle": "Sombrero_Galaxy",
            "summary": "Central bulge of the Sombrero Galaxy (M104), home to a 1-billion-solar-mass supermassive black hole surrounded by ~2,000 globular clusters.",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Sombrero_Galaxy",
            "secondaryUrl": "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-104/",
        },
    ]
    for es in extragalactic_stars:
        stars_map[es["name"]] = es

    extragalactic_planets = [
        {
            "id": "pl_m51_uls_1b",
            "type": "planet",
            "name": "M51-ULS-1b (Extragalactic Candidate)",
            "starId": "star_m51_uls_1",
            "starName": "M51-ULS-1 (X-ray Binary)",
            "galaxyId": "gal_whirlpool",
            "distanceLy": 28000000.0,
            "distancePc": 8584839.0,
            "earthDistLabel": "~28,000,000 ly (Whirlpool Galaxy M51)",
            "habitability": "extragalactic_candidate",
            "planetClass": "gas_giant",
            "esi": None,
            "radiusRe": 9.0,
            "massMe": 95.0,
            "gravityG": None,
            "densityGcm3": None,
            "insolEarth": None,
            "tempEqK": None,
            "tempSurfK": None,
            "semiMajorAu": 45.0,
            "orbitalPeriodDays": None,
            "eccentricity": None,
            "discoveryMethod": "X-ray Transit (Unconfirmed)",
            "discoveryBucket": "other",
            "discoveryYear": 2021,
            "discoveryFacility": "NASA Chandra X-ray Observatory",
            "catalogSource": "Unconfirmed Extragalactic Candidate",
            "tidalLock": False,
            "wikiTitle": "M51-ULS-1b",
            "learnMoreUrl": "https://science.nasa.gov/universe/exoplanets/chandra-sees-evidence-for-possible-planet-in-another-galaxy/",
            "secondaryUrl": "https://en.wikipedia.org/wiki/M51-ULS-1b",
            "methodologyNote": (
                "Unconfirmed candidate detected via a 3-hour dip in X-ray brightness in M51. Because its ~70-year orbit "
                "takes decades to repeat, a second transit is required for official confirmation."
            ),
            "summary": "Strongest known extragalactic planet candidate (~Saturn-sized), orbiting an intense X-ray binary 28 million light-years away in the Whirlpool Galaxy (M51).",
        },
        {
            "id": "pl_pa_99_n2_b",
            "type": "planet",
            "name": "PA-99-N2 b (M31 Candidate)",
            "starId": "star_pa_99_n2",
            "starName": "PA-99-N2 Lens Star (M31)",
            "galaxyId": "gal_andromeda",
            "distanceLy": 2537000.0,
            "distancePc": 777848.0,
            "earthDistLabel": "~2,537,000 ly (Andromeda Galaxy M31)",
            "habitability": "extragalactic_candidate",
            "planetClass": "gas_giant",
            "esi": None,
            "radiusRe": 12.0,
            "massMe": 2015.0,
            "gravityG": None,
            "densityGcm3": None,
            "insolEarth": None,
            "tempEqK": None,
            "tempSurfK": None,
            "semiMajorAu": None,
            "orbitalPeriodDays": None,
            "eccentricity": None,
            "discoveryMethod": "Gravitational Microlensing (Unconfirmed)",
            "discoveryBucket": "other",
            "discoveryYear": 1999,
            "discoveryFacility": "POINT-AGAPE Collaboration",
            "catalogSource": "Unconfirmed Extragalactic Candidate",
            "tidalLock": False,
            "wikiTitle": "PA-99-N2",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/PA-99-N2",
            "secondaryUrl": "https://science.nasa.gov/universe/exoplanets/",
            "methodologyNote": (
                "One-off pixel microlensing event observed toward Andromeda (M31). Microlensing events cannot repeat, "
                "so the ~6.3 Jupiter-mass planet interpretation remains unconfirmed."
            ),
            "summary": "Unconfirmed ~6.3 Jupiter-mass microlensing candidate in Andromeda (M31), illustrating how gravitational lensing can briefly probe worlds in neighboring galaxies.",
        },
        {
            "id": "pl_q0957_b",
            "type": "planet",
            "name": "Q0957+561 b (Twin Quasar Lens Candidate)",
            "starId": "star_q0957_lens",
            "starName": "Q0957+561 Lens Halo (YGKOW G1)",
            "galaxyId": "gal_q0957",
            "distanceLy": 3700000000.0,
            "distancePc": 1134425158.0,
            "earthDistLabel": "~3.7 billion ly (YGKOW G1 Lens Galaxy)",
            "habitability": "extragalactic_candidate",
            "planetClass": "super_earth",
            "esi": None,
            "radiusRe": 1.5,
            "massMe": 3.0,
            "gravityG": None,
            "densityGcm3": None,
            "insolEarth": None,
            "tempEqK": None,
            "tempSurfK": None,
            "semiMajorAu": None,
            "orbitalPeriodDays": None,
            "eccentricity": None,
            "discoveryMethod": "Quasar Microlensing (Unconfirmed)",
            "discoveryBucket": "other",
            "discoveryYear": 1996,
            "discoveryFacility": "Harvard-Smithsonian CfA / Schild (1996)",
            "catalogSource": "Unconfirmed Extragalactic Candidate",
            "tidalLock": False,
            "wikiTitle": "Twin_Quasar",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Twin_Quasar",
            "methodologyNote": (
                "Schild (1996, ApJ 464, 125) identified sub-year microlensing fluctuations in Twin Quasar Q0957+561 "
                "consistent with a ~3 Earth-mass planetary object in the intervening lens galaxy. Non-repeatable event."
            ),
            "summary": "Historic 1996 gravitational microlensing signal suggesting a ~3 Earth-mass planetary body 3.7 billion light-years away inside lens galaxy YGKOW G1.",
        },
        {
            "id": "pl_rxj1131_pop",
            "type": "planet",
            "name": "RX J1131−1231 Rogue Planets (Population)",
            "starId": "star_rxj1131_halo",
            "starName": "RX J1131−1231 Lensing Halo",
            "galaxyId": "gal_rxj1131",
            "distanceLy": 3800000000.0,
            "distancePc": 1165085296.0,
            "earthDistLabel": "~3.8 billion ly (RX J1131−1231 Lens Galaxy)",
            "habitability": "extragalactic_candidate",
            "planetClass": "terrestrial",
            "esi": None,
            "radiusRe": 1.0,
            "massMe": 1.0,
            "gravityG": None,
            "densityGcm3": None,
            "insolEarth": None,
            "tempEqK": None,
            "tempSurfK": None,
            "semiMajorAu": None,
            "orbitalPeriodDays": None,
            "eccentricity": None,
            "discoveryMethod": "Chandra X-ray Microlensing (Statistical)",
            "discoveryBucket": "other",
            "discoveryYear": 2018,
            "discoveryFacility": "NASA Chandra X-ray Observatory (Dai & Guerras 2018)",
            "catalogSource": "Extragalactic Statistical Detection (ApJL)",
            "tidalLock": False,
            "wikiTitle": "RX_J1131-1231",
            "learnMoreUrl": "https://chandra.harvard.edu/press/18_releases/press_020218.html",
            "secondaryUrl": "https://iopscience.iop.org/article/10.3847/2041-8213/aaa5fb",
            "methodologyNote": (
                "Dai & Guerras (2018, ApJL 853, L27) measured energy shifts in lensed quasar Fe Kα X-ray emission, "
                "best explained by ~2,000 unbound Moon-to-Jupiter-mass planets per main-sequence star in the lens galaxy."
            ),
            "summary": "Statistical Chandra X-ray microlensing evidence for trillions of free-floating Moon-to-Jupiter-mass planets inside a galaxy 3.8 billion light-years away.",
        },
        {
            "id": "pl_q2237_pop",
            "type": "planet",
            "name": "Q2237+0305 Microlensing Planets (Candidate)",
            "starId": "star_q2237_bulge",
            "starName": "Q2237+0305 Einstein Cross Lens Core",
            "galaxyId": "gal_q2237",
            "distanceLy": 400000000.0,
            "distancePc": 122640557.0,
            "earthDistLabel": "~400 million ly (Einstein Cross Lens Galaxy)",
            "habitability": "extragalactic_candidate",
            "planetClass": "terrestrial",
            "esi": None,
            "radiusRe": 1.0,
            "massMe": 1.0,
            "gravityG": None,
            "densityGcm3": None,
            "insolEarth": None,
            "tempEqK": None,
            "tempSurfK": None,
            "semiMajorAu": None,
            "orbitalPeriodDays": None,
            "eccentricity": None,
            "discoveryMethod": "Quasar Microlensing (Statistical)",
            "discoveryBucket": "other",
            "discoveryYear": 2004,
            "discoveryFacility": "OGLE / Quasar Microlensing Surveys",
            "catalogSource": "Extragalactic Microlensing Candidate",
            "tidalLock": False,
            "wikiTitle": "Einstein_Cross",
            "learnMoreUrl": "https://en.wikipedia.org/wiki/Einstein_Cross",
            "secondaryUrl": "https://en.wikipedia.org/wiki/Extragalactic_planet",
            "methodologyNote": (
                "Brightness anomalies across the four lensed Einstein Cross images are used to constrain low-mass stellar "
                "and planetary-mass compact objects inside the foreground z = 0.0394 spiral bulge."
            ),
            "summary": "Extragalactic microlensing probe of substellar and planetary-mass bodies inside the Einstein Cross lens galaxy ~400 million light-years away.",
        },
    ]
    for ep in extragalactic_planets:
        planets_by_name[ep["name"]] = ep

    galaxies = build_curated_galaxies()
    stars = sorted(stars_map.values(), key=lambda s: (s["distanceLy"], s["name"]))
    planets = sorted(planets_by_name.values(), key=lambda p: (p["distanceLy"], p.get("semiMajorAu") or 9999.0, p["name"]))

    # Annotate planet counts on stars & summary strings where missing
    planets_per_star: dict[str, list[dict[str, Any]]] = {}
    for p in planets:
        planets_per_star.setdefault(p["starId"], []).append(p)

    for s in stars:
        plist = planets_per_star.get(s["id"], [])
        s["planetCount"] = len(plist)
        s["habitableCount"] = sum(1 for p in plist if p["habitability"] in {"conservative", "optimistic", "earth"})
        if not s.get("summary"):
            hab_txt = f", including {s['habitableCount']} in the habitable zone" if s["habitableCount"] else ""
            s["summary"] = (
                f"Milky Way {s['spectralType']} star located {s['distanceLy']:,.2f} light-years from Earth"
                + (f" in {s['constellation']}" if s.get("constellation") else "")
                + f". Mapped with {s['planetCount']} planet(s){hab_txt}."
            )

    print("4. Resolving and verifying real NASA/ESA/Wikimedia images in parallel...")
    all_items = galaxies + stars + planets
    wiki_items = [item for item in all_items if item.get("wikiTitle")]
    unique_titles = sorted({item["wikiTitle"] for item in wiki_items})
    title_to_img: dict[str, tuple[str | None, str | None]] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        future_map = {pool.submit(fetch_wikipedia_image, t): t for t in unique_titles}
        for fut in concurrent.futures.as_completed(future_map):
            t = future_map[fut]
            title_to_img[t] = fut.result()

    img_count = 0
    for item in all_items:
        wt = item.pop("wikiTitle", None)
        if wt and wt in title_to_img:
            img_url, credit = title_to_img[wt]
            if img_url:
                item["imageUrl"] = img_url
                if item.get("type") == "planet" and item.get("discoveryBucket") != "solar_system":
                    item["imageCredit"] = "Artist's Concept — NASA / ESA / Wikimedia"
                else:
                    item["imageCredit"] = credit
                img_count += 1
            else:
                item["imageUrl"] = None
                item["imageCredit"] = None
        else:
            item["imageUrl"] = None
            item["imageCredit"] = None

    print(f"   Verified real HTTP-200 image URLs: {img_count} / {len(all_items)} items (others use procedural scientific renderer).")

    # Validation checks
    all_ids = [x["id"] for x in all_items]
    assert len(all_ids) == len(set(all_ids)), "Duplicate object IDs detected!"
    star_ids = {s["id"] for s in stars}
    galaxy_ids = {g["id"] for g in galaxies}
    for s in stars:
        assert s["galaxyId"] in galaxy_ids, f"Invalid galaxyId on star {s['name']}"
        assert s["distanceLy"] >= 0
    for p in planets:
        assert p["starId"] in star_ids, f"Invalid starId on planet {p['name']}"
        assert p["galaxyId"] in galaxy_ids, f"Invalid galaxyId on planet {p['name']}"
        assert p["distanceLy"] >= 0

    con_count = sum(1 for p in planets if p["habitability"] == "conservative")
    opt_count = sum(1 for p in planets if p["habitability"] == "optimistic")
    ocean_count = sum(1 for p in planets if p["habitability"] == "ocean_moon")
    nearby_stars_count = sum(1 for s in stars if s["distanceLy"] <= 16.0)

    payload = {
        "meta": {
            "generatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "nasaTotalConfirmedExoplanets": total_nasa_confirmed,
            "phlHwcUpdate": "2024-03-12",
            "post2024HabitableAdditions": post_2024_hab_count,
            "estimatedObservableUniverseGalaxies": "200 billion – 2 trillion",
            "localGroupGalaxies": "80+",
            "counts": {
                "galaxies": len(galaxies),
                "stars": len(stars),
                "nearbyStars16Ly": nearby_stars_count,
                "planetsAndMoons": len(planets),
                "earth": 1,
                "conservativeHz": con_count,
                "optimisticHz": opt_count,
                "totalPotentiallyHabitable": con_count + opt_count,
                "oceanMoons": ocean_count,
                "verifiedImages": img_count,
            },
            "sources": [
                {"name": "NASA Exoplanet Archive (pscomppars)", "url": "https://exoplanetarchive.ipac.caltech.edu/"},
                {"name": "PHL Habitable Worlds Catalog (UPR Arecibo)", "url": "https://phl.upr.edu/hwc"},
                {"name": "NASA Planetary Fact Sheet", "url": "https://nssdc.gsfc.nasa.gov/planetary/factsheet/"},
                {"name": "Kopparapu et al. (2014) HZ Equations", "url": "https://iopscience.iop.org/article/10.1088/2041-8205/787/2/L29"},
            ],
        },
        "galaxies": galaxies,
        "stars": stars,
        "planets": planets,
    }

    json_path = os.path.join(data_dir, "cosmos_data.json")
    js_path = os.path.join(data_dir, "cosmos_data.js")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2, allow_nan=False)
    with open(js_path, "w", encoding="utf-8") as f:
        f.write("window.COSMOS_DATA = ")
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        f.write(";\n")

    print("\n=== BUILD SUMMARY ===")
    print(json.dumps(payload["meta"]["counts"], indent=2))
    print(f"Post-2024 NASA habitable additions: {post_2024_hab_count}")
    print(f"Wrote {json_path} and {js_path}")


if __name__ == "__main__":
    main()
