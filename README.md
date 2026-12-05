# Galactic Habitable Worlds Atlas

An interactive HTML5 astronomical atlas mapping our Solar System, adjacent star systems, **all 81 known potentially habitable exoplanets** (Conservative & Optimistic samples), real extragalactic landmarks, and 13 galaxies—with scientific specs for human life and habitable zone methodology.

**Live GitHub Pages URL:** https://nemanja-agent.github.io/galactic_map/

---

## Features

- **Cosmic Map (2D):** Logarithmic multi-scale view spanning Solar System AU orbits, nearby stars (`<= 20 ly`), Milky Way exoplanet host systems (`~5,000 ly`), the Milky Way halo (`52.8 kly`), and 13 featured galaxies up to `3.8 Gly` populated with Hubble/Webb/Chandra astronomical landmarks plus all 5 known extragalactic candidates (`PA-99-N2 b` in Andromeda M31, `M51-ULS-1b` in Whirlpool M51, `Q2237+0305` Einstein Cross, `Q0957+561 b` Twin Quasar, and `RX J1131−1231`). Click any star system or external galaxy halo to focus directly on its orbits or interior, and seamlessly zoom back out across every scale.
- **3D Orbital & Galactic View:** Interactive 3D perspective projection (`drag` to tilt/orbit, `Shift+drag` to pan, `scroll` to zoom to cursor) showing true NASA Solar System orbital plane inclinations (`Mercury 7.0°`, `Pluto 17.2°`, etc.), 3D habitable zone bands, and `(glon, glat)` galactic coordinates with drop-stems to the reference plane.
- **Orbit Shape Toggle:** Switch between **Schematic** (circular) and **Realistic** (eccentric Keplerian ellipses with true focus, perihelion orientation, measured exoplanet eccentricities $e$, and the Sun's `~230 Myr` galactic orbit around Sagittarius A\*) across 2D, 3D, and the Inspector Mini-Orrery.
- **Kopparapu Habitable Zone Chart:** Interactive $T_{\text{eff}}$ vs. stellar insolation flux ($S_\oplus$) diagram plotted with exact Kopparapu et al. (2014) Conservative and Optimistic climate limits.
- **Filters & Object Inspector:** Filter by habitability tier, planet class, host star spectral type (`O`–`M`, Brown/White Dwarf), galaxy, detection method, distance, and Earth Similarity Index (ESI). Click any body to inspect verified NASA/ESA/Wikimedia imagery (with procedural Canvas fallback), distance to Earth/Sun, side-by-side Earth/Sun/Milky Way comparisons, mini-orrery, and links to NASA/SIMBAD/Wikipedia.
- **Human Life & Methodology Modal:** Accessible explanations of human physiological planetary requirements, Kopparapu (2014) HZ equations, rocky radius/mass cutoffs, ESI, JWST spectroscopy, and extragalactic context.

## Data Sources

- **NASA Exoplanet Archive (`pscomppars`):** Confirmed exoplanet, host star, and post-2024 discovery parameters.
- **PHL Habitable Worlds Catalog (UPR Arecibo):** Official Conservative (`29`) and Optimistic (`41`) potentially habitable worlds baseline, augmented with `11` post-2024 confirmed NASA additions classified via Kopparapu et al. (2014).
- **NASA Planetary Fact Sheet:** Solar System planetary & orbital elements (semi-major axis, eccentricity, inclination, longitude of ascending node, argument of perihelion).

## Regenerating the Dataset

No build step is required to host or run the app (open `index.html` directly or serve statically). To refresh live NASA/PHL catalogs:

```bash
python3 scripts/build_data.py
```
