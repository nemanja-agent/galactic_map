/* Galactic & Habitable Worlds Interactive Atlas
 * Multi-scale HTML5 Canvas map, Kopparapu HZ scatter plot, sortable catalog,
 * interactive filter highlighting, and Earth/Sun/Milky Way comparison inspector.
 */
(function () {
  "use strict";

  const PC_TO_LY = 3.261563777;

  const SPECTRAL_COLORS = {
    O: "#7da6ff",
    B: "#9bb8ff",
    A: "#e2edff",
    F: "#fff6e5",
    G: "#ffe484",
    K: "#ffb066",
    M: "#ff6b4a",
    BD: "#b56eff",
    WD: "#bae6fd",
  };

  const HAB_META = {
    earth: { label: "Earth (Known Human Life)", badgeClass: "badge-earth", color: "#3b82f6" },
    conservative: { label: "Conservative HZ", badgeClass: "badge-con", color: "#10b981" },
    optimistic: { label: "Optimistic HZ", badgeClass: "badge-opt", color: "#22d3ee" },
    ocean_moon: { label: "Subsurface Ocean Moon", badgeClass: "badge-moon", color: "#818cf8" },
    extragalactic_candidate: { label: "Extragalactic Candidate", badgeClass: "badge-extra", color: "#f472b6" },
    none: { label: "Non-Habitable / Sibling", badgeClass: "badge-none", color: "#64748b" },
  };

  const PCLASS_LABELS = {
    terrestrial: "Terrestrial / Rocky",
    super_earth: "Super-Earth",
    sub_neptune: "Sub-Neptune / Ice Giant",
    gas_giant: "Gas Giant (Jovian)",
    dwarf_moon: "Dwarf Planet / Moon",
  };

  let DATA = null;
  let BY_ID = new Map();
  let STAR_BY_ID = new Map();
  let GALAXY_BY_ID = new Map();
  let PLANETS_BY_STAR = new Map();

  // Application state
  const state = {
    view: "map", // "map" | "map3d" | "hz" | "catalog"
    catalogTab: "habitable",
    catalogSort: { key: "distanceLy", dir: "asc" },
    filterMode: "highlight", // "highlight" | "isolate"
    orbitMode: "schematic", // "schematic" | "realistic"
    focusedGalaxyId: null,
    selectedId: null,
    hoveredItem: null,
    activePreset: null,
    filters: {
      hab: new Set(),
      pclass: new Set(),
      spec: new Set(),
      galaxy: new Set(),
      disc: new Set(),
      maxDistLy: Infinity,
      minEsi: 0,
    },
    // Cosmic map 2D camera
    focusedStarId: null,
    cam: {
      x: 0,
      y: 0,
      zoom: 0.96, // initial ~100 ly radius view
      targetX: 0,
      targetY: 0,
      targetZoom: 0.96,
      animating: false,
    },
    // 3D Orbital & Galactic camera (with true 3D pivot tx, ty, tz)
    cam3d: {
      tx: 0,
      ty: 0,
      tz: 0,
      targetTx: 0,
      targetTy: 0,
      targetTz: 0,
      yaw: 0.55,
      pitch: 0.58, // ~33 deg perspective tilt
      zoom: 9.2,
      scale: "solar",
      targetYaw: 0.55,
      targetPitch: 0.58,
      targetZoom: 9.2,
      animating: false,
    },
    // HZ chart camera
    hzCam: {
      xMin: 0.14,
      xMax: 3.4,
      yMin: 2300,
      yMax: 7300,
    },
    hitTargets: [],
    hitTargets3d: [],
    hzHitTargets: [],
    pulsePhase: 0,
  };

  // ---------- Utility helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const isMobileViewport = () => window.innerWidth <= 900;

  function openSidebarDrawer() {
    $("#filter-sidebar")?.classList.remove("hidden");
    $("#btn-open-sidebar")?.classList.add("hidden");
    if (isMobileViewport()) {
      $("#drawer-backdrop")?.classList.remove("hidden");
      $("#inspector-drawer")?.classList.add("hidden");
    }
  }

  function closeSidebarDrawer() {
    $("#filter-sidebar")?.classList.add("hidden");
    $("#btn-open-sidebar")?.classList.remove("hidden");
    $("#drawer-backdrop")?.classList.add("hidden");
  }

  function findClosestHit(targets, mx, my, extraRadius = 0) {
    let found = null;
    let bestDist = Infinity;
    for (const ht of targets) {
      const d = Math.hypot(mx - ht.sx, my - ht.sy);
      if (d <= ht.r + extraRadius && d < bestDist) {
        bestDist = d;
        found = ht.item;
      }
    }
    return found;
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(v, digits = 2) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    if (Math.abs(v) >= 1000000) return v.toLocaleString(undefined, { maximumFractionDigits: 1 });
    if (Math.abs(v) >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 0 });
    return Number(v).toLocaleString(undefined, { maximumFractionDigits: digits });
  }

  function fmtTemp(k) {
    if (k === null || k === undefined || Number.isNaN(k)) return "—";
    const c = k - 273.15;
    return `${Math.round(c)} °C (${Math.round(k)} K)`;
  }

  function fmtDistanceLy(ly) {
    if (ly === null || ly === undefined) return "—";
    if (ly === 0) return "0 ly (Solar System)";
    if (ly >= 1e9) return `${(ly / 1e9).toFixed(2)} Gly`;
    if (ly >= 1e6) return `${(ly / 1e6).toFixed(2)} Mly`;
    if (ly >= 1000) return `${Math.round(ly).toLocaleString()} ly`;
    return `${ly.toFixed(2)} ly`;
  }

  function voyagerTimeString(ly) {
    if (!ly || ly <= 0) return "In our Solar System";
    // Voyager 1 travels ~17 km/s = ~1/17,500 light-year per year
    const yrs = ly * 17500;
    if (yrs >= 1e9) return `~${(yrs / 1e9).toFixed(1)} billion years at Voyager-1 speed (17 km/s)`;
    if (yrs >= 1e6) return `~${(yrs / 1e6).toFixed(1)} million years at Voyager-1 speed (17 km/s)`;
    return `~${Math.round(yrs).toLocaleString()} years at Voyager-1 speed (17 km/s)`;
  }

  function sliderToMaxDistLy(val) {
    const v = Number(val);
    if (v >= 100) return Infinity;
    if (v <= 0) return 0.001; // Solar system only
    // Smooth log scale from 1 ly to 35,000,000 ly
    return Math.pow(10, (v / 99) * 7.55 - 0.1);
  }

  function hasAnyActiveFilter() {
    const f = state.filters;
    return (
      f.hab.size > 0 ||
      f.pclass.size > 0 ||
      f.spec.size > 0 ||
      f.galaxy.size > 0 ||
      f.disc.size > 0 ||
      Number.isFinite(f.maxDistLy) ||
      f.minEsi > 0
    );
  }

  function planetMatchesFilter(p) {
    const f = state.filters;
    if (f.hab.size > 0 && !f.hab.has(p.habitability)) return false;
    if (f.pclass.size > 0 && !f.pclass.has(p.planetClass)) return false;
    if (f.galaxy.size > 0 && !f.galaxy.has(p.galaxyId)) return false;
    if (f.disc.size > 0 && !f.disc.has(p.discoveryBucket)) return false;
    if (Number.isFinite(f.maxDistLy) && p.distanceLy > f.maxDistLy) return false;
    if (f.minEsi > 0 && (p.esi === null || p.esi === undefined || p.esi < f.minEsi)) return false;
    if (f.spec.size > 0) {
      const st = STAR_BY_ID.get(p.starId);
      if (!st || !f.spec.has(st.spectralBucket)) return false;
    }
    return true;
  }

  function starMatchesFilter(s) {
    const f = state.filters;
    if (f.galaxy.size > 0 && !f.galaxy.has(s.galaxyId)) return false;
    if (Number.isFinite(f.maxDistLy) && s.distanceLy > f.maxDistLy) return false;
    if (f.spec.size > 0 && !f.spec.has(s.spectralBucket)) return false;

    const planetCriteriaActive = f.hab.size > 0 || f.pclass.size > 0 || f.disc.size > 0 || f.minEsi > 0;
    if (planetCriteriaActive) {
      const plist = PLANETS_BY_STAR.get(s.id) || [];
      return plist.some((p) => planetMatchesFilter(p));
    }
    return true;
  }

  function galaxyMatchesFilter(g) {
    const f = state.filters;
    if (f.galaxy.size > 0 && !f.galaxy.has(g.id)) return false;
    if (Number.isFinite(f.maxDistLy) && g.distanceLy > f.maxDistLy) return false;

    const childFilterActive = f.hab.size > 0 || f.pclass.size > 0 || f.spec.size > 0 || f.disc.size > 0 || f.minEsi > 0;
    if (childFilterActive) {
      const anyPlanet = DATA.planets.some((p) => p.galaxyId === g.id && planetMatchesFilter(p));
      const anyStar = DATA.stars.some((s) => s.galaxyId === g.id && starMatchesFilter(s));
      return anyPlanet || anyStar;
    }
    return true;
  }

  function itemMatchesFilter(item) {
    if (!item) return true;
    if (item.type === "planet") return planetMatchesFilter(item);
    if (item.type === "star") return starMatchesFilter(item);
    if (item.type === "galaxy") return galaxyMatchesFilter(item);
    return true;
  }

  // ---------- Coordinate Projection for Multi-Scale Cosmic Map & Orbits ----------
  const WORLD_SOLAR_MAX = 34;

  function auToVis(au) {
    return 4.5 + 16.5 * Math.log10(1 + Math.max(0.15, au) * 1.15);
  }

  function worldDistFromLy(dLy) {
    const d = Math.max(0.1, dLy || 1);
    return 46 + 135 * Math.log10(1 + d / 0.7);
  }

  function lyFromWorldDist(wr) {
    return Math.max(1, 0.7 * (Math.pow(10, (wr - 46) / 135) - 1));
  }

  // Computes a point (x, y, z) on a Solar System planet's orbit at eccentric anomaly E.
  // When useInclination is false (2D), z = 0 and inclination is flattened while preserving true Keplerian ellipse.
  function solarOrbitalPoint(p, E, useRealistic, useInclination = false, moonOffsetIdx = 0) {
    const au = Math.max(0.25, p.semiMajorAu || 1);
    const eReal = useRealistic ? Math.min(0.6, p.eccentricity || 0) : 0;
    let aVis = auToVis(au);
    let eVis = 0;
    if (useRealistic && eReal > 0.001) {
      const rPeri = auToVis(au * (1 - eReal));
      const rAp = auToVis(au * (1 + eReal));
      aVis = (rPeri + rAp) / 2;
      eVis = (rAp - rPeri) / Math.max(0.001, rAp + rPeri);
    }
    const bVis = aVis * Math.sqrt(Math.max(0.05, 1 - eVis * eVis));

    const xo = aVis * (Math.cos(E) - eVis);
    const yo = bVis * Math.sin(E);

    const wRad = ((useRealistic ? (p.argPeriDeg || 0) : 0) * Math.PI) / 180;
    const iRad = ((useInclination ? (p.inclinationDeg || 0) : 0) * Math.PI) / 180;
    const oRad = ((useRealistic ? (p.ascNodeDeg || 0) : 0) * Math.PI) / 180;

    // Standard 3D orbital element rotation (perihelion -> inclination -> ascending node)
    const cw = Math.cos(wRad), sw = Math.sin(wRad);
    const ci = Math.cos(iRad), si = Math.sin(iRad);
    const co = Math.cos(oRad), so = Math.sin(oRad);

    const x1 = xo * cw - yo * sw;
    const y1 = xo * sw + yo * cw;

    const x2 = x1;
    const y2 = y1 * ci;
    const z2 = y1 * si;

    const wx = x2 * co - y2 * so;
    const wy = x2 * so + y2 * co;
    const wz = z2;

    if (moonOffsetIdx > 0) {
      const mAng = moonOffsetIdx * 2.1;
      return { wx: wx + Math.cos(mAng) * 1.45, wy: wy + Math.sin(mAng) * 1.45, wz, rOrbit: aVis };
    }
    return { wx, wy, wz, rOrbit: aVis };
  }

  function solarMeanAnomalyAngle(p, indexOffset = 0) {
    const au = Math.max(0.25, p.semiMajorAu || 1);
    return ((p.name.charCodeAt(0) * 1.7 + au * 2.4 + indexOffset * 0.42) % (Math.PI * 2));
  }

  function galaxyWorldPos(gal) {
    if (gal.id === "gal_milky_way") {
      // Galactic Center sits at 26,670 ly toward glon = 0°
      const r = worldDistFromLy(26670);
      return { wx: r, wy: 0, wz: 0 };
    }
    const r = worldDistFromLy(gal.distanceLy);
    const l = ((gal.glon || 0) * Math.PI) / 180;
    const b = ((gal.glat || 0) * Math.PI) / 180;
    return {
      wx: r * Math.cos(l),
      wy: -r * Math.sin(l),
      wz: r * Math.sin(b) * 0.75,
    };
  }

  function starWorldPos(star) {
    if (star.isSolarSystem) return { wx: 0, wy: 0, wz: 0 };
    // Extragalactic star inside an external galaxy's soft halo
    if (star.galaxyId !== "gal_milky_way") {
      const gal = GALAXY_BY_ID.get(star.galaxyId);
      const gpos = gal ? galaxyWorldPos(gal) : { wx: 0, wy: 0, wz: 0 };
      const peers = DATA.stars.filter((x) => x.galaxyId === star.galaxyId);
      const idx = Math.max(0, peers.findIndex((x) => x.id === star.id));
      const ang = (idx / Math.max(1, peers.length)) * Math.PI * 2 + 0.55;
      const off = state.focusedGalaxyId === star.galaxyId ? 38 : 14;
      return {
        wx: gpos.wx + Math.cos(ang) * off,
        wy: gpos.wy + Math.sin(ang) * off,
        wz: gpos.wz + 4 * (idx % 2 === 0 ? 1 : -1),
      };
    }
    const r = worldDistFromLy(star.distanceLy);
    const l = ((star.glon || 0) * Math.PI) / 180;
    const b = ((star.glat || 0) * Math.PI) / 180;
    const latJitter = ((star.glat || 0) % 7) * 0.012;
    return {
      wx: r * Math.cos(l + latJitter),
      wy: -r * Math.sin(l + latJitter),
      wz: r * Math.sin(b),
    };
  }

  function solarPlanetWorldPos(p, indexOffset = 0) {
    const E = solarMeanAnomalyAngle(p, indexOffset);
    return solarOrbitalPoint(p, E, state.orbitMode === "realistic", false, indexOffset);
  }

  function worldToScreen(wx, wy, canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    return {
      sx: (wx - state.cam.x) * state.cam.zoom + w / 2,
      sy: (wy - state.cam.y) * state.cam.zoom + h / 2,
    };
  }

  function screenToWorld(sx, sy, canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    return {
      wx: (sx - w / 2) / state.cam.zoom + state.cam.x,
      wy: (sy - h / 2) / state.cam.zoom + state.cam.y,
    };
  }

  function minCosmicZoom(canvas) {
    const halfPx = canvas ? Math.max(180, Math.min(canvas.clientWidth || 900, canvas.clientHeight || 680) * 0.44) : 290;
    return halfPx / worldDistFromLy(12000000000);
  }

  function animateCamera(tx, ty, tzoom) {
    state.cam.targetX = tx;
    state.cam.targetY = ty;
    state.cam.targetZoom = Math.max(minCosmicZoom($("#cosmic-canvas")), Math.min(40, tzoom));
    state.cam.animating = true;
  }

  function maybeAutoExitFocusOnZoomOut(is3D, nextZoom) {
    if (state.focusedStarId && nextZoom < 2.2) {
      const s = STAR_BY_ID.get(state.focusedStarId);
      state.focusedStarId = null;
      if (s && s.galaxyId !== "gal_milky_way") {
        focusExternalGalaxy(s.galaxyId);
        return true;
      }
      const spos = s ? starWorldPos(s) : { wx: 0, wy: 0, wz: 0 };
      const landZoom = s && s.isSolarSystem ? 3.5 : 2.8;
      if (is3D) {
        state.cam3d.tx = state.cam3d.targetTx = spos.wx;
        state.cam3d.ty = state.cam3d.targetTy = spos.wy;
        state.cam3d.tz = state.cam3d.targetTz = spos.wz;
        state.cam3d.zoom = state.cam3d.targetZoom = landZoom;
        state.cam3d.animating = false;
        $$(".scale3d-btn").forEach((b) => b.classList.remove("active"));
        updateFocusBanners();
        update3DScaleReadout();
      } else {
        state.cam.x = state.cam.targetX = spos.wx;
        state.cam.y = state.cam.targetY = spos.wy;
        state.cam.zoom = state.cam.targetZoom = landZoom;
        state.cam.animating = false;
        $$(".scale-btn").forEach((b) => b.classList.remove("active"));
        updateFocusBanners();
        updateScaleReadout();
      }
      return true;
    }
    if (state.focusedGalaxyId && nextZoom < 0.95) {
      const g = GALAXY_BY_ID.get(state.focusedGalaxyId);
      state.focusedGalaxyId = null;
      const gpos = g ? galaxyWorldPos(g) : { wx: 0, wy: 0, wz: 0 };
      if (is3D) {
        state.cam3d.tx = state.cam3d.targetTx = gpos.wx;
        state.cam3d.ty = state.cam3d.targetTy = gpos.wy;
        state.cam3d.tz = state.cam3d.targetTz = gpos.wz;
        state.cam3d.zoom = state.cam3d.targetZoom = 0.65;
        state.cam3d.animating = false;
        $$(".scale3d-btn").forEach((b) => b.classList.remove("active"));
        updateFocusBanners();
        update3DScaleReadout();
      } else {
        state.cam.x = state.cam.targetX = gpos.wx;
        state.cam.y = state.cam.targetY = gpos.wy;
        state.cam.zoom = state.cam.targetZoom = 0.65;
        state.cam.animating = false;
        $$(".scale-btn").forEach((b) => b.classList.remove("active"));
        updateFocusBanners();
        updateScaleReadout();
      }
      return true;
    }
    return false;
  }

  function updateFocusBanners() {
    const b2d = $("#focused-galaxy-banner");
    const b3d = $("#focused-3d-banner");
    let text = null;
    if (state.focusedStarId) {
      const s = STAR_BY_ID.get(state.focusedStarId);
      if (s) text = `Focused System: ${s.name} (${s.isSolarSystem ? "Solar System" : fmtDistanceLy(s.distanceLy)})`;
    } else if (state.focusedGalaxyId) {
      const g = GALAXY_BY_ID.get(state.focusedGalaxyId);
      if (g) text = `Focused Galaxy: ${g.name} (${g.distanceLabel})`;
    }
    for (const [banner, lbl] of [
      [b2d, $("#focused-galaxy-label")],
      [b3d, $("#focused-3d-label")],
    ]) {
      if (!banner || !lbl) continue;
      if (text) {
        lbl.textContent = text;
        banner.classList.remove("hidden");
      } else {
        banner.classList.add("hidden");
      }
    }
  }

  // Dynamic logarithmic scale mapper for ANY star system (Solar System or Exoplanet Host)
  function getSystemScale(star) {
    const plist = PLANETS_BY_STAR.get(star.id) || [];
    if (star.isSolarSystem) {
      return {
        isSolar: true,
        minAu: 0.25,
        maxAu: 45,
        auToR: auToVis,
      };
    }
    const aus = plist
      .map((p) => {
        if (p.semiMajorAu && p.semiMajorAu > 0) return p.semiMajorAu;
        if (p.orbitalPeriodDays && star.massSolar) {
          const pyrs = p.orbitalPeriodDays / 365.25;
          return Math.cbrt(star.massSolar * pyrs * pyrs);
        }
        return null;
      })
      .filter((x) => x !== null && x > 0);
    if (star.hzOptMinAu) aus.push(star.hzOptMinAu);
    if (star.hzOptMaxAu) aus.push(star.hzOptMaxAu);
    if (aus.length === 0) aus.push(0.05, 1.0);

    const minAu = Math.min(...aus) * 0.55;
    const maxAu = Math.max(...aus) * 1.35;
    const lMin = Math.log10(Math.max(0.002, minAu));
    const lMax = Math.log10(Math.max(0.02, maxAu));
    const span = Math.max(0.35, lMax - lMin);
    return {
      isSolar: false,
      minAu,
      maxAu,
      auToR: (au) => 5.5 + ((Math.log10(Math.max(0.002, au)) - lMin) / span) * 25.5,
    };
  }

  function systemOrbitalPoint(p, star, sysScale, E, useRealistic, useInclination, pIdx = 0) {
    if (sysScale.isSolar) {
      return solarOrbitalPoint(p, E, useRealistic, useInclination, pIdx);
    }
    let au = p.semiMajorAu;
    if (!au && p.orbitalPeriodDays && star.massSolar) {
      const pyrs = p.orbitalPeriodDays / 365.25;
      au = Math.cbrt(star.massSolar * pyrs * pyrs);
    }
    au = Math.max(0.003, au || 0.1);
    const eReal = useRealistic ? Math.min(0.65, p.eccentricity || 0) : 0;
    let aVis = sysScale.auToR(au);
    let eVis = 0;
    if (useRealistic && eReal > 0.002) {
      const rPeri = sysScale.auToR(au * (1 - eReal));
      const rAp = sysScale.auToR(au * (1 + eReal));
      aVis = (rPeri + rAp) / 2;
      eVis = (rAp - rPeri) / Math.max(0.001, rAp + rPeri);
    }
    const bVis = aVis * Math.sqrt(Math.max(0.05, 1 - eVis * eVis));
    const xo = aVis * (Math.cos(E) - eVis);
    const yo = bVis * Math.sin(E);

    const wRad = useRealistic ? ((pIdx * 67) % 360) * (Math.PI / 180) : 0;
    // Small realistic mutual orbital inclination (0.5°–3.5°) so 3D orbital planes are visible
    const incDeg = useInclination ? (p.inclinationDeg != null ? p.inclinationDeg : ((pIdx % 4) - 1.5) * 1.4) : 0;
    const iRad = (incDeg * Math.PI) / 180;
    const oRad = useRealistic ? ((pIdx * 113) % 360) * (Math.PI / 180) : 0;

    const cw = Math.cos(wRad), sw = Math.sin(wRad);
    const ci = Math.cos(iRad), si = Math.sin(iRad);
    const co = Math.cos(oRad), so = Math.sin(oRad);

    const x1 = xo * cw - yo * sw;
    const y1 = xo * sw + yo * cw;
    const y2 = y1 * ci;
    const z2 = y1 * si;
    return {
      wx: x1 * co - y2 * so,
      wy: x1 * so + y2 * co,
      wz: z2,
      rOrbit: aVis,
      au,
      incDeg,
    };
  }

  function focusExternalGalaxy(galId) {
    const g = GALAXY_BY_ID.get(galId);
    if (!g || g.id === "gal_milky_way") return;
    state.focusedGalaxyId = g.id;
    state.focusedStarId = null;
    updateFocusBanners();

    if (state.view === "map3d") {
      state.cam3d.targetTx = 0;
      state.cam3d.targetTy = 0;
      state.cam3d.targetTz = 0;
      state.cam3d.targetZoom = 3.1;
      state.cam3d.animating = true;
      $$(".scale3d-btn").forEach((b) => b.classList.remove("active"));
      $("#scale3d-readout").textContent = `3D Galaxy: ${g.shortName}`;
      render3DView();
    } else {
      const gpos = galaxyWorldPos(g);
      animateCamera(gpos.wx, gpos.wy, 2.5);
      updateScaleReadout();
    }
  }

  function focusStarSystem(starId) {
    const s = STAR_BY_ID.get(starId);
    if (!s) return;
    state.focusedStarId = s.id;
    state.focusedGalaxyId = null;
    updateFocusBanners();

    if (state.view === "map3d") {
      state.cam3d.targetTx = 0;
      state.cam3d.targetTy = 0;
      state.cam3d.targetTz = 0;
      state.cam3d.targetZoom = 9.2;
      state.cam3d.animating = true;
      $$(".scale3d-btn").forEach((b) => b.classList.toggle("active", s.isSolarSystem && b.dataset.scale3d === "solar"));
      $("#scale3d-readout").textContent = s.isSolarSystem
        ? "3D Solar System (Ecliptic Plane 0°)"
        : `3D System: ${s.name}`;
      render3DView();
    } else {
      animateCamera(0, 0, s.isSolarSystem ? 12.5 : 10.2);
      $$(".scale-btn").forEach((b) => b.classList.toggle("active", s.isSolarSystem && b.dataset.scale === "solar"));
      updateScaleReadout();
    }
  }

  function returnToMilkyWay(targetScale = "milkyway") {
    state.focusedGalaxyId = null;
    state.focusedStarId = null;
    updateFocusBanners();
    if (state.view === "map3d") {
      set3DScale(targetScale || "milkyway");
    } else {
      setScalePreset(targetScale || "milkyway");
    }
  }

  function setScalePreset(preset) {
    if (preset === "solar") {
      focusStarSystem("star_sun");
      return;
    }
    state.focusedGalaxyId = null;
    state.focusedStarId = null;
    updateFocusBanners();
    $$(".scale-btn").forEach((b) => b.classList.toggle("active", b.dataset.scale === preset));
    const canvas = $("#cosmic-canvas");
    const halfPx = canvas ? Math.max(200, Math.min(canvas.clientWidth || 900, canvas.clientHeight || 700) * 0.44) : 310;
    const zoomForLy = (ly) => halfPx / worldDistFromLy(ly);

    if (preset === "nearby") animateCamera(0, 0, zoomForLy(20));
    else if (preset === "local") animateCamera(0, 0, zoomForLy(100));
    else if (preset === "hz81") animateCamera(0, 0, zoomForLy(5200));
    else if (preset === "milkyway") animateCamera(0, 0, zoomForLy(55000));
    else if (preset === "galaxies") animateCamera(0, 0, zoomForLy(4200000000));
  }

  function updateScaleReadout() {
    const canvas = $("#cosmic-canvas");
    if (!canvas) return;
    if (state.focusedStarId) {
      const s = STAR_BY_ID.get(state.focusedStarId);
      $("#scale-readout").textContent = s ? `System: ${s.name}` : "Focused System";
      return;
    }
    if (state.focusedGalaxyId) {
      const g = GALAXY_BY_ID.get(state.focusedGalaxyId);
      $("#scale-readout").textContent = `Focused: ${g ? g.shortName : "Galaxy"}`;
      return;
    }
    const halfPx = Math.min(canvas.clientWidth, canvas.clientHeight) * 0.44;
    const worldR = halfPx / Math.max(0.05, state.cam.zoom);
    let txt = "";
    if (worldR <= WORLD_SOLAR_MAX + 6) {
      const au = Math.max(0.3, (Math.pow(10, Math.max(0, worldR - 4.5) / 16.5) - 1) / 1.15);
      txt = `View Radius: ~${au.toFixed(1)} AU (Solar System)`;
    } else {
      const ly = lyFromWorldDist(worldR);
      txt = `View Radius: ~${fmtDistanceLy(ly)}`;
    }
    $("#scale-readout").textContent = txt;
  }

  // ---------- Cosmic Map Rendering (2D) ----------
  function renderCosmicMap() {
    const canvas = $("#cosmic-canvas");
    if (!canvas || state.view !== "map") return;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    if (state.cam.animating) {
      const dx = state.cam.targetX - state.cam.x;
      const dy = state.cam.targetY - state.cam.y;
      const dz = state.cam.targetZoom - state.cam.zoom;
      state.cam.x += dx * 0.16;
      state.cam.y += dy * 0.16;
      state.cam.zoom += dz * 0.16;
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(dz) < 0.005) {
        state.cam.x = state.cam.targetX;
        state.cam.y = state.cam.targetY;
        state.cam.zoom = state.cam.targetZoom;
        state.cam.animating = false;
      }
      updateScaleReadout();
    }

    state.pulsePhase += 0.045;
    const pulse = 0.5 + 0.5 * Math.sin(state.pulsePhase);

    ctx.save();
    ctx.scale(dpr, dpr);

    // Space gradient
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
    bgGrad.addColorStop(0, "#0b1430");
    bgGrad.addColorStop(0.6, "#060b1c");
    bgGrad.addColorStop(1, "#03050e");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle parallax background stars
    ctx.fillStyle = "rgba(210, 228, 255, 0.25)";
    for (let i = 0; i < 140; i++) {
      const sx = (((i * 7919) % 1000) / 1000) * w - ((state.cam.x * 0.06) % w);
      const sy = (((i * 6271) % 1000) / 1000) * h - ((state.cam.y * 0.06) % h);
      const px = ((sx % w) + w) % w;
      const py = ((sy % h) + h) % h;
      const r = i % 3 === 0 ? 1.3 : 0.8;
      ctx.fillRect(px, py, r, r);
    }

    const origin = worldToScreen(0, 0, canvas);
    const activeFilter = hasAnyActiveFilter();
    const isolate = state.filterMode === "isolate" && activeFilter;
    const hits = [];
    const realistic = state.orbitMode === "realistic";

    // 0. Focused Star System 2D View (when clicking any exoplanet host star like TRAPPIST-1 or Kepler-186)
    if (state.focusedStarId && state.focusedStarId !== "star_sun") {
      const fstar = STAR_BY_ID.get(state.focusedStarId);
      if (fstar) {
        const sysScale = getSystemScale(fstar);
        const plist = PLANETS_BY_STAR.get(fstar.id) || [];

        // Subtle AU reference rings
        const ringRadii = [8, 16, 24, 32];
        ctx.strokeStyle = "rgba(148, 178, 255, 0.14)";
        ctx.lineWidth = 1;
        for (const rr of ringRadii) {
          ctx.setLineDash([4, 6]);
          ctx.beginPath();
          ctx.arc(origin.sx, origin.sy, rr * state.cam.zoom, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Shaded Optimistic (cyan) and Conservative (emerald) Habitable Zone
        if (fstar.hzOptMinAu && fstar.hzOptMaxAu) {
          const r1 = sysScale.auToR(fstar.hzOptMinAu) * state.cam.zoom;
          const r2 = sysScale.auToR(fstar.hzOptMaxAu) * state.cam.zoom;
          ctx.fillStyle = "rgba(34, 211, 238, 0.12)";
          ctx.beginPath();
          ctx.arc(origin.sx, origin.sy, r2, 0, Math.PI * 2);
          ctx.arc(origin.sx, origin.sy, r1, 0, Math.PI * 2, true);
          ctx.fill();
        }
        if (fstar.hzConMinAu && fstar.hzConMaxAu) {
          const r1 = sysScale.auToR(fstar.hzConMinAu) * state.cam.zoom;
          const r2 = sysScale.auToR(fstar.hzConMaxAu) * state.cam.zoom;
          ctx.fillStyle = "rgba(16, 185, 129, 0.22)";
          ctx.beginPath();
          ctx.arc(origin.sx, origin.sy, r2, 0, Math.PI * 2);
          ctx.arc(origin.sx, origin.sy, r1, 0, Math.PI * 2, true);
          ctx.fill();
          ctx.fillStyle = "rgba(16, 185, 129, 0.78)";
          ctx.font = "10.5px -apple-system, sans-serif";
          ctx.fillText(`Habitable Zone (${fstar.hzConMinAu}–${fstar.hzConMaxAu} AU)`, origin.sx + r1 + 4, origin.sy - 8);
        }

        // Centered host star
        const sCol = SPECTRAL_COLORS[fstar.spectralBucket] || "#ffe484";
        const sHalo = ctx.createRadialGradient(origin.sx, origin.sy, 2, origin.sx, origin.sy, 28);
        sHalo.addColorStop(0, "#fff");
        sHalo.addColorStop(0.35, sCol);
        sHalo.addColorStop(1, "transparent");
        ctx.fillStyle = sHalo;
        ctx.beginPath();
        ctx.arc(origin.sx, origin.sy, 28, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = sCol;
        ctx.beginPath();
        ctx.arc(origin.sx, origin.sy, 8.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fde68a";
        ctx.font = "700 12px -apple-system, sans-serif";
        ctx.fillText(fstar.name, origin.sx + 12, origin.sy - 10);
        hits.push({ item: fstar, sx: origin.sx, sy: origin.sy, r: 14 });

        if (realistic) {
          ctx.fillStyle = "rgba(56, 189, 248, 0.82)";
          ctx.font = "11px -apple-system, sans-serif";
          ctx.fillText("Realistic Keplerian Orbits (measured eccentricities e)", 16, 86);
        }

        // All planets in this star system
        plist.forEach((p, idx) => {
          const matches = planetMatchesFilter(p);
          if (isolate && !matches) return;
          const alpha = activeFilter ? (matches ? 1 : 0.18) : 1;
          ctx.globalAlpha = alpha;

          const E0 = ((idx / Math.max(1, plist.length)) * Math.PI * 2 + 0.4) % (Math.PI * 2);
          const pt = systemOrbitalPoint(p, fstar, sysScale, E0, realistic, false, idx);
          const scr = worldToScreen(pt.wx, pt.wy, canvas);

          ctx.strokeStyle =
            p.habitability === "conservative"
              ? "rgba(16, 185, 129, 0.55)"
              : p.habitability === "optimistic"
              ? "rgba(34, 211, 238, 0.48)"
              : "rgba(148, 178, 255, 0.25)";
          ctx.lineWidth = p.habitability === "conservative" || p.habitability === "optimistic" ? 1.4 : 0.9;
          ctx.beginPath();
          for (let k = 0; k <= 64; k++) {
            const ep = systemOrbitalPoint(p, fstar, sysScale, (k / 64) * Math.PI * 2, realistic, false, idx);
            const sp = worldToScreen(ep.wx, ep.wy, canvas);
            if (k === 0) ctx.moveTo(sp.sx, sp.sy);
            else ctx.lineTo(sp.sx, sp.sy);
          }
          ctx.stroke();

          const pr = p.habitability === "conservative" || p.habitability === "optimistic" ? 5.8 : 4.2;
          const col = HAB_META[p.habitability]?.color || "#94a3b8";
          if (state.selectedId === p.id || (activeFilter && matches)) {
            ctx.strokeStyle = state.selectedId === p.id ? "#fbbf24" : col;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, pr + 4 + pulse * 2, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(scr.sx, scr.sy, pr, 0, Math.PI * 2);
          ctx.fill();

          const auTxt = pt.au
            ? ` (${pt.au.toFixed(3)} AU${realistic && p.eccentricity && p.eccentricity >= 0.05 ? `, e=${p.eccentricity.toFixed(2)}` : ""})`
            : "";
          ctx.fillStyle = "#f1f5f9";
          ctx.font = "600 11px -apple-system, sans-serif";
          ctx.fillText(p.name + auTxt, scr.sx + pr + 6, scr.sy + 4);
          ctx.globalAlpha = 1;
          hits.push({ item: p, sx: scr.sx, sy: scr.sy, r: 12 });
        });

        state.hitTargets = hits;
        ctx.restore();
        return;
      }
    }

    // 1. Concentric Cosmic Distance Rings (hidden if focused tightly on an external galaxy)
    if (!state.focusedGalaxyId) {
      const rings = [
        { ly: 5, label: "5 ly (Alpha Cen)" },
        { ly: 15, label: "15 ly (Adjacent Stars)" },
        { ly: 50, label: "50 ly" },
        { ly: 250, label: "250 ly" },
        { ly: 1500, label: "1,500 ly (Kepler / TESS)" },
        { ly: 52850, label: "52.8 kly (Milky Way Edge)" },
        { ly: 250000, label: "250 kly (Satellite Galaxies)" },
        { ly: 3000000, label: "3 Mly (Local Group)" },
        { ly: 30000000, label: "30 Mly (M51 / M104)" },
        { ly: 3800000000, label: "3.8 Gly (Quasar Lenses)" },
      ];
      ctx.lineWidth = 1;
      ctx.font = "10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const rg of rings) {
        const wr = worldDistFromLy(rg.ly);
        const sr = wr * state.cam.zoom;
        if (sr < 24 || sr > Math.max(w, h) * 3.5) continue;
        ctx.strokeStyle = rg.ly >= 100000 ? "rgba(167, 139, 250, 0.16)" : "rgba(148, 178, 255, 0.11)";
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.arc(origin.sx, origin.sy, sr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        if (sr > 45 && sr < Math.max(w, h) * 1.4) {
          ctx.fillStyle = "rgba(148, 178, 255, 0.44)";
          ctx.fillText(rg.label, origin.sx + 6, origin.sy - sr + 12);
        }
      }

      // Milky Way Enclosing Soft-Circle Halo (centered at Sagittarius A*, 26,670 ly toward glon=0, encompassing Sol and all MW stars)
      const mwGal = GALAXY_BY_ID.get("gal_milky_way");
      const mwMatches = mwGal ? galaxyMatchesFilter(mwGal) : true;
      if (!isolate || mwMatches) {
        const sgrPos = worldToScreen(worldDistFromLy(26670), 0, canvas);
        const mwOuterR = worldDistFromLy(52850) * state.cam.zoom * 1.04;
        if (mwOuterR > 35) {
          const mwAlpha = activeFilter ? (mwMatches ? 1 : 0.2) : 1;
          ctx.save();
          ctx.globalAlpha = mwAlpha;
          const mwGrad = ctx.createRadialGradient(sgrPos.sx, sgrPos.sy, mwOuterR * 0.05, sgrPos.sx, sgrPos.sy, mwOuterR);
          mwGrad.addColorStop(0, "rgba(251, 191, 36, 0.14)");
          mwGrad.addColorStop(0.35, "rgba(167, 139, 250, 0.065)");
          mwGrad.addColorStop(0.85, "rgba(139, 92, 246, 0.035)");
          mwGrad.addColorStop(1, "rgba(139, 92, 246, 0)");
          ctx.fillStyle = mwGrad;
          ctx.beginPath();
          ctx.arc(sgrPos.sx, sgrPos.sy, mwOuterR, 0, Math.PI * 2);
          ctx.fill();

          // Soft enclosing border ring
          ctx.strokeStyle =
            state.selectedId === "gal_milky_way"
              ? "#fbbf24"
              : activeFilter && mwMatches
              ? "rgba(167, 139, 250, 0.55)"
              : "rgba(167, 139, 250, 0.24)";
          ctx.lineWidth = state.selectedId === "gal_milky_way" ? 2.2 : 1.3;
          ctx.setLineDash([8, 6]);
          ctx.beginPath();
          ctx.arc(sgrPos.sx, sgrPos.sy, mwOuterR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);

          // Sagittarius A* (Galactic Center) marker
          if (mwOuterR > 55 && mwOuterR < w * 3) {
            ctx.fillStyle = "#fbbf24";
            ctx.beginPath();
            ctx.arc(sgrPos.sx, sgrPos.sy, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = "10.5px -apple-system, sans-serif";
            ctx.fillStyle = "rgba(253, 230, 138, 0.8)";
            ctx.fillText("Galactic Center (Sgr A*, 26.7 kly)", sgrPos.sx + 6, sgrPos.sy + 3);
          }

          // Sun's Realistic Galactic Orbit around Sgr A* (R = 26,670 ly, ~230 Myr, e ≈ 0.07)
          const sunGalR = worldDistFromLy(26670) * state.cam.zoom;
          if (state.orbitMode === "realistic" && sunGalR > 36 && sunGalR < w * 3.5) {
            ctx.strokeStyle = "rgba(251, 191, 36, 0.42)";
            ctx.lineWidth = 1.25;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.arc(sgrPos.sx, sgrPos.sy, sunGalR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            // Direction arrow near Sol's galactic azimuth
            const arrX = origin.sx;
            const arrY = origin.sy;
            ctx.fillStyle = "#fbbf24";
            ctx.beginPath();
            ctx.moveTo(arrX, arrY - 12);
            ctx.lineTo(arrX - 4, arrY - 4);
            ctx.lineTo(arrX + 4, arrY - 4);
            ctx.closePath();
            ctx.fill();
            if (sunGalR < Math.max(w, h) * 1.4) {
              ctx.font = "10.5px -apple-system, sans-serif";
              ctx.fillStyle = "rgba(253, 230, 138, 0.85)";
              ctx.fillText("Sun Galactic Orbit (~230 Myr, 230 km/s, e≈0.07)", sgrPos.sx - 125, sgrPos.sy - sunGalR - 8);
            }
          }

          // Clickable Milky Way Halo Label
          if (mwGal && mwOuterR > 65 && mwOuterR < Math.max(w, h) * 1.45) {
            const lblX = sgrPos.sx;
            const lblY = sgrPos.sy + mwOuterR - 10;
            ctx.font = "600 11.5px -apple-system, sans-serif";
            ctx.fillStyle = "#ddd6fe";
            ctx.fillText("Milky Way Galaxy (Enclosing Home Halo)", lblX - 110, lblY);
            hits.push({ item: mwGal, sx: lblX, sy: lblY - 4, r: 90 });
          }
          ctx.restore();
        }
      }

      // Subtle Kepler Field Cone
      if (state.cam.zoom < 1.9 && state.cam.zoom > 0.22) {
        const kAngle = (-76.3 * Math.PI) / 180;
        const rInner = worldDistFromLy(200) * state.cam.zoom;
        const rOuter = worldDistFromLy(4500) * state.cam.zoom;
        ctx.fillStyle = "rgba(56, 189, 248, 0.045)";
        ctx.beginPath();
        ctx.arc(origin.sx, origin.sy, rOuter, kAngle - 0.14, kAngle + 0.14);
        ctx.arc(origin.sx, origin.sy, rInner, kAngle + 0.14, kAngle - 0.14, true);
        ctx.closePath();
        ctx.fill();
        if (rOuter > 110 && rOuter < w * 1.1) {
          ctx.fillStyle = "rgba(56, 189, 248, 0.45)";
          ctx.font = "10px -apple-system, sans-serif";
          ctx.fillText("Kepler Field (Cygnus)", origin.sx + Math.cos(kAngle) * rOuter * 0.72, origin.sy + Math.sin(kAngle) * rOuter * 0.72);
        }
      }

      // 2. Solar System Zone (Realistic Ellipses OR Schematic Circles)
      const solarPxR = WORLD_SOLAR_MAX * state.cam.zoom;
      if (solarPxR > 26) {
        const rHzConIn = auToVis(0.95) * state.cam.zoom;
        const rHzConOut = auToVis(1.67) * state.cam.zoom;
        ctx.fillStyle = "rgba(16, 185, 129, 0.11)";
        ctx.beginPath();
        ctx.arc(origin.sx, origin.sy, rHzConOut, 0, Math.PI * 2);
        ctx.arc(origin.sx, origin.sy, rHzConIn, 0, Math.PI * 2, true);
        ctx.fill();

        if (solarPxR > 80) {
          ctx.fillStyle = "rgba(16, 185, 129, 0.65)";
          ctx.font = "10px -apple-system, sans-serif";
          ctx.fillText("Sun Habitable Zone", origin.sx + rHzConIn + 4, origin.sy + 4);
        }

        const solarPlanets = PLANETS_BY_STAR.get("star_sun") || [];
        let moonIdx = 0;
        for (const p of solarPlanets) {
          const matches = planetMatchesFilter(p);
          if (isolate && !matches) continue;
          const isMoon =
            p.planetClass === "dwarf_moon" &&
            (p.name.includes("Europa") || p.name.includes("Enceladus") || p.name.includes("Titan"));
          const pos = solarPlanetWorldPos(p, isMoon ? ++moonIdx : 0);
          const scr = worldToScreen(pos.wx, pos.wy, canvas);

          const alpha = activeFilter ? (matches ? 1 : 0.16) : 1;
          ctx.globalAlpha = alpha;

          if (!isMoon) {
            ctx.strokeStyle =
              p.id === "pl_earth"
                ? "rgba(59, 130, 246, 0.5)"
                : realistic && (p.eccentricity || 0) > 0.08
                ? "rgba(244, 184, 96, 0.35)"
                : "rgba(148, 178, 255, 0.19)";
            ctx.lineWidth = p.id === "pl_earth" ? 1.5 : 0.9;
            ctx.beginPath();
            const steps = 64;
            for (let k = 0; k <= steps; k++) {
              const E = (k / steps) * Math.PI * 2;
              const pt = solarOrbitalPoint(p, E, realistic, false, 0);
              const sp = worldToScreen(pt.wx, pt.wy, canvas);
              if (k === 0) ctx.moveTo(sp.sx, sp.sy);
              else ctx.lineTo(sp.sx, sp.sy);
            }
            ctx.stroke();
          }

          const pr = p.id === "pl_earth" ? 5.2 : p.planetClass === "gas_giant" ? 6.0 : isMoon ? 3.2 : 4.0;
          const col = HAB_META[p.habitability]?.color || "#94a3b8";

          if ((activeFilter && matches) || state.selectedId === p.id) {
            ctx.strokeStyle = state.selectedId === p.id ? "#fbbf24" : col;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, pr + 4 + pulse * 2.5, 0, Math.PI * 2);
            ctx.stroke();
          }

          ctx.fillStyle =
            p.id === "pl_mars"
              ? "#f97316"
              : p.id === "pl_venus"
              ? "#fcd34d"
              : p.id === "pl_jupiter"
              ? "#fdba74"
              : p.id === "pl_saturn"
              ? "#fde68a"
              : col;
          ctx.beginPath();
          ctx.arc(scr.sx, scr.sy, pr, 0, Math.PI * 2);
          ctx.fill();

          if (solarPxR > 125 || p.id === "pl_earth" || p.id === "pl_mars" || p.id === "pl_jupiter" || p.id === "pl_neptune" || (activeFilter && matches)) {
            const shortName = p.name
              .replace(" (Dwarf Planet)", "")
              .replace(" (Jupiter II)", "")
              .replace(" (Saturn II)", "")
              .replace(" (Saturn VI)", "");
            ctx.fillStyle = "#e2e8f0";
            ctx.font = "10.5px -apple-system, sans-serif";
            const lx = scr.sx + pr + 5;
            const ly = scr.sy + 3;
            if (!isMoon && (solarPxR > 220 || p.id === "pl_earth" || p.id === "pl_jupiter" || p.id === "pl_neptune")) {
              ctx.fillText(shortName, lx, ly);
            } else if (solarPxR > 260) {
              ctx.fillText(shortName, lx, ly);
            }
          }
          ctx.globalAlpha = 1;
          hits.push({ item: p, sx: scr.sx, sy: scr.sy, r: Math.max(10, pr + 5) });
        }
      }
    }

    // 3. External Galaxies rendered as Soft Glowing Enclosing Halos
    for (const g of DATA.galaxies) {
      if (g.id === "gal_milky_way") continue;
      if (state.focusedGalaxyId && state.focusedGalaxyId !== g.id) continue;
      const matches = galaxyMatchesFilter(g);
      if (isolate && !matches) continue;
      const gpos = galaxyWorldPos(g);
      const scr = worldToScreen(gpos.wx, gpos.wy, canvas);
      if (scr.sx < -240 || scr.sx > w + 240 || scr.sy < -240 || scr.sy > h + 240) continue;

      const alpha = activeFilter ? (matches ? 1 : 0.16) : 1;
      ctx.globalAlpha = alpha;

      // Halo radius expands cleanly when focused so internal candidate systems sit visibly inside!
      const isFocused = state.focusedGalaxyId === g.id;
      const haloR = isFocused ? 95 * state.cam.zoom : Math.max(22, (g.id === "gal_andromeda" ? 28 : 22));

      const gGrad = ctx.createRadialGradient(scr.sx, scr.sy, 2, scr.sx, scr.sy, haloR);
      gGrad.addColorStop(0, "rgba(233, 213, 255, 0.38)");
      gGrad.addColorStop(0.5, "rgba(167, 139, 250, 0.16)");
      gGrad.addColorStop(1, "rgba(167, 139, 250, 0)");
      ctx.fillStyle = gGrad;
      ctx.beginPath();
      ctx.arc(scr.sx, scr.sy, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Soft perimeter ring
      ctx.strokeStyle =
        state.selectedId === g.id || isFocused
          ? "#fbbf24"
          : activeFilter && matches
          ? "#c4b5fd"
          : "rgba(196, 181, 253, 0.42)";
      ctx.lineWidth = state.selectedId === g.id || isFocused ? 2 : 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(scr.sx, scr.sy, haloR * 0.82, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Spiral glyph at galaxy core
      ctx.save();
      ctx.translate(scr.sx, scr.sy);
      ctx.rotate(-0.35);
      ctx.strokeStyle = "rgba(233, 213, 255, 0.65)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.min(18, haloR * 0.42), Math.min(8, haloR * 0.19), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#ede9fe";
      ctx.font = "600 11.5px -apple-system, sans-serif";
      ctx.fillText(g.shortName, scr.sx + haloR * 0.82 + 6, scr.sy + 4);
      const galPlanets = DATA.planets.filter((p) => p.galaxyId === g.id);
      if (isFocused && galPlanets.length === 0) {
        ctx.fillStyle = "rgba(196, 181, 253, 0.88)";
        ctx.font = "11px -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(
          "No planets detected yet at this distance — showing real landmark stars & clusters",
          scr.sx,
          scr.sy + haloR * 0.82 + 22
        );
        ctx.textAlign = "left";
      }
      ctx.globalAlpha = 1;
      hits.push({ item: g, sx: scr.sx, sy: scr.sy, r: Math.max(22, haloR * 0.78) });
    }

    // 4. Draw Stars & Orbiting Exoplanets (Milky Way OR inside Focused External Galaxy)
    const drawnLabelBoxes = [];
    function canPlaceLabel(lx, ly, lw, lh) {
      if (drawnLabelBoxes.length > 65) return false;
      for (const b of drawnLabelBoxes) {
        if (lx < b.x + b.w && lx + lw > b.x && ly - lh < b.y && ly > b.y - b.h) return false;
      }
      drawnLabelBoxes.push({ x: lx, y: ly, w: lw, h: lh });
      return true;
    }

    for (const s of DATA.stars) {
      if (state.focusedGalaxyId && s.galaxyId !== state.focusedGalaxyId) continue;
      if (state.focusedStarId && state.focusedStarId !== "star_sun" && s.id !== state.focusedStarId) continue;
      const sMatches = starMatchesFilter(s);
      if (isolate && !sMatches) continue;
      const spos = starWorldPos(s);
      const scr = worldToScreen(spos.wx, spos.wy, canvas);
      if (scr.sx < -80 || scr.sx > w + 80 || scr.sy < -80 || scr.sy > h + 80) continue;

      const alpha = activeFilter ? (sMatches ? 1 : 0.14) : 1;
      ctx.globalAlpha = alpha;

      const starColor = SPECTRAL_COLORS[s.spectralBucket] || "#ffd27d";
      const baseR = s.isSolarSystem ? 7.5 : s.habitableCount > 0 ? 5.2 : 3.8;

      const halo = ctx.createRadialGradient(scr.sx, scr.sy, 0, scr.sx, scr.sy, baseR * 3.1);
      halo.addColorStop(0, starColor);
      halo.addColorStop(0.35, starColor + "88");
      halo.addColorStop(1, "transparent");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(scr.sx, scr.sy, baseR * 3.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = starColor;
      ctx.beginPath();
      ctx.arc(scr.sx, scr.sy, baseR, 0, Math.PI * 2);
      ctx.fill();

      const showRing = state.selectedId === s.id || (activeFilter && sMatches) || s.habitableCount > 0;
      if (showRing && !s.isSolarSystem) {
        ctx.strokeStyle =
          state.selectedId === s.id
            ? "#fbbf24"
            : activeFilter && sMatches
            ? "#22d3ee"
            : "rgba(16, 185, 129, 0.55)";
        ctx.lineWidth = state.selectedId === s.id || (activeFilter && sMatches) ? 1.8 : 1.1;
        ctx.beginPath();
        ctx.arc(scr.sx, scr.sy, baseR + 4 + (activeFilter && sMatches ? pulse * 2.5 : 0), 0, Math.PI * 2);
        ctx.stroke();
      }

      if (!s.isSolarSystem) {
        const plist = PLANETS_BY_STAR.get(s.id) || [];
        if (plist.length > 0 && (state.cam.zoom >= 0.55 || s.galaxyId !== "gal_milky_way")) {
          const orbitR = baseR + (s.galaxyId !== "gal_milky_way" ? 13 : 9);
          plist.forEach((p, idx) => {
            const pMatches = planetMatchesFilter(p);
            if (isolate && !pMatches) return;
            const ang = (idx / plist.length) * Math.PI * 2 - 0.5;
            const px = scr.sx + Math.cos(ang) * orbitR;
            const py = scr.sy + Math.sin(ang) * orbitR;
            const pCol = HAB_META[p.habitability]?.color || "#64748b";
            const pr =
              p.habitability === "conservative" ||
              p.habitability === "optimistic" ||
              p.habitability === "extragalactic_candidate"
                ? 3.8
                : 2.1;

            ctx.globalAlpha = activeFilter ? (pMatches ? 1 : 0.15) : 0.95;
            ctx.fillStyle = pCol;
            ctx.beginPath();
            ctx.arc(px, py, pr, 0, Math.PI * 2);
            ctx.fill();
            if (state.selectedId === p.id || (activeFilter && pMatches && fHasPlanetFilter())) {
              ctx.strokeStyle = state.selectedId === p.id ? "#fbbf24" : pCol;
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.arc(px, py, pr + 2.5, 0, Math.PI * 2);
              ctx.stroke();
            }
            hits.push({ item: p, sx: px, sy: py, r: 9 });
          });
        }
      }

      ctx.globalAlpha = alpha;
      const priority =
        s.isSolarSystem ||
        state.selectedId === s.id ||
        (activeFilter && sMatches) ||
        s.isNearby ||
        s.habitableCount >= 2 ||
        s.galaxyId !== "gal_milky_way";

      if (priority || state.cam.zoom > 1.7) {
        const label = s.isSolarSystem ? "Sol (Sun)" : s.name;
        ctx.font = s.isSolarSystem ? "700 12px -apple-system, sans-serif" : "11px -apple-system, sans-serif";
        const lw = ctx.measureText(label).width;
        const lx = s.isSolarSystem ? scr.sx - lw * 0.5 : scr.sx + baseR + 12;
        const ly = s.isSolarSystem ? scr.sy - baseR - 8 : scr.sy + 4;
        if (s.isSolarSystem || state.selectedId === s.id || canPlaceLabel(lx, ly, lw + 6, 13)) {
          ctx.fillStyle = s.isSolarSystem ? "#fde68a" : activeFilter && sMatches ? "#ffffff" : "#cbd5e1";
          ctx.fillText(label, lx, ly);
        }
      }

      ctx.globalAlpha = 1;
      hits.push({ item: s, sx: scr.sx, sy: scr.sy, r: Math.max(9, baseR + 4) });
    }

    state.hitTargets = hits;
    ctx.restore();
  }

  // ---------- 3D Orbital & Galactic View ----------
  function project3D(wx, wy, wz, canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const { tx, ty, tz, yaw, pitch, zoom } = state.cam3d;
    const dx = wx - tx;
    const dy = wy - ty;
    const dz = wz - tz;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);

    // Rotate around Z (yaw)
    const x1 = dx * cy - dy * sy;
    const y1 = dx * sy + dy * cy;

    // Tilt around X (pitch: 0 = edge-on, PI/2 = top-down)
    const yScreen = y1 * sp - dz * cp;
    const depth = y1 * cp + dz * sp;

    const fov = 950;
    const scale = zoom * (fov / Math.max(140, fov - depth * zoom * 0.42));
    return {
      sx: w / 2 + x1 * scale,
      sy: h / 2 + yScreen * scale,
      depth,
      scale,
    };
  }

  function unproject3DPlane(sx, sy, canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const { tx, ty, yaw, pitch, zoom } = state.cam3d;
    // Clamp sin(pitch) to avoid wild jumps when near edge-on tilt
    const sp = Math.max(0.25, Math.sin(pitch));
    const x1 = (sx - w / 2) / Math.max(0.05, zoom);
    const y1 = (sy - h / 2) / (Math.max(0.05, zoom) * sp);
    const cy = Math.cos(yaw), syaw = Math.sin(yaw);
    return {
      wx: tx + x1 * cy + y1 * syaw,
      wy: ty - x1 * syaw + y1 * cy,
    };
  }

  function update3DScaleReadout() {
    const el = $("#scale3d-readout");
    if (!el) return;
    if (state.focusedStarId) {
      const s = STAR_BY_ID.get(state.focusedStarId);
      el.textContent = s?.isSolarSystem
        ? "3D Solar System (Ecliptic Plane 0°)"
        : `3D System: ${s ? s.name : "Star"}`;
      return;
    }
    if (state.focusedGalaxyId) {
      const g = GALAXY_BY_ID.get(state.focusedGalaxyId);
      el.textContent = `3D Galaxy: ${g ? g.shortName : "Galaxy"}`;
      return;
    }
    const canvas = $("#canvas-3d");
    const halfPx = canvas ? Math.min(canvas.clientWidth || 800, canvas.clientHeight || 600) * 0.42 : 290;
    const worldR = halfPx / Math.max(0.05, state.cam3d.zoom);
    const ly = lyFromWorldDist(worldR);
    el.textContent = `3D View Radius: ~${fmtDistanceLy(ly)}`;
  }

  function set3DTilt(preset) {
    $$(".tilt3d-btn").forEach((b) => b.classList.toggle("active", b.dataset.tilt === preset));
    if (preset === "top") state.cam3d.targetPitch = 1.54; // ~88 deg
    else if (preset === "persp") state.cam3d.targetPitch = 0.58; // ~33 deg
    else if (preset === "edge") state.cam3d.targetPitch = 0.08; // ~4.5 deg edge-on
    state.cam3d.animating = true;
    render3DView();
  }

  function set3DScale(scale) {
    if (scale === "solar") {
      focusStarSystem("star_sun");
      return;
    }
    state.focusedStarId = null;
    state.focusedGalaxyId = null;
    updateFocusBanners();

    state.cam3d.scale = scale;
    $$(".scale3d-btn").forEach((b) => b.classList.toggle("active", b.dataset.scale3d === scale));
    const canvas = $("#canvas-3d");
    const halfPx = canvas ? Math.max(200, Math.min(canvas.clientWidth || 900, canvas.clientHeight || 680) * 0.42) : 290;
    state.cam3d.targetTx = 0;
    state.cam3d.targetTy = 0;
    state.cam3d.targetTz = 0;
    if (scale === "nearby") {
      state.cam3d.targetZoom = halfPx / worldDistFromLy(20);
    } else if (scale === "local") {
      state.cam3d.targetZoom = halfPx / worldDistFromLy(100);
    } else if (scale === "hz81") {
      state.cam3d.targetZoom = halfPx / worldDistFromLy(5200);
    } else if (scale === "milkyway") {
      state.cam3d.targetZoom = halfPx / worldDistFromLy(55000);
    } else if (scale === "galaxies") {
      state.cam3d.targetZoom = halfPx / worldDistFromLy(4200000000);
    }
    state.cam3d.animating = true;
    update3DScaleReadout();
    render3DView();
  }

  function render3DView() {
    const canvas = $("#canvas-3d");
    if (!canvas || state.view !== "map3d") return;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    if (state.cam3d.animating) {
      state.cam3d.tx += (state.cam3d.targetTx - state.cam3d.tx) * 0.16;
      state.cam3d.ty += (state.cam3d.targetTy - state.cam3d.ty) * 0.16;
      state.cam3d.tz += (state.cam3d.targetTz - state.cam3d.tz) * 0.16;
      state.cam3d.yaw += (state.cam3d.targetYaw - state.cam3d.yaw) * 0.16;
      state.cam3d.pitch += (state.cam3d.targetPitch - state.cam3d.pitch) * 0.16;
      state.cam3d.zoom += (state.cam3d.targetZoom - state.cam3d.zoom) * 0.16;
      if (
        Math.abs(state.cam3d.targetTx - state.cam3d.tx) < 0.05 &&
        Math.abs(state.cam3d.targetTy - state.cam3d.ty) < 0.05 &&
        Math.abs(state.cam3d.targetYaw - state.cam3d.yaw) < 0.004 &&
        Math.abs(state.cam3d.targetPitch - state.cam3d.pitch) < 0.004 &&
        Math.abs(state.cam3d.targetZoom - state.cam3d.zoom) < 0.005
      ) {
        state.cam3d.tx = state.cam3d.targetTx;
        state.cam3d.ty = state.cam3d.targetTy;
        state.cam3d.tz = state.cam3d.targetTz;
        state.cam3d.yaw = state.cam3d.targetYaw;
        state.cam3d.pitch = state.cam3d.targetPitch;
        state.cam3d.zoom = state.cam3d.targetZoom;
        state.cam3d.animating = false;
      }
      update3DScaleReadout();
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#040714";
    ctx.fillRect(0, 0, w, h);

    const activeFilter = hasAnyActiveFilter();
    const isolate = state.filterMode === "isolate" && activeFilter;
    const realistic = state.orbitMode === "realistic";
    const drawQueue = [];
    const hits3d = [];

    const drawn3dBoxes = [];
    const canPlace3DLabel = (lx, ly, lw, lh) => {
      if (drawn3dBoxes.length > 75) return false;
      for (const b of drawn3dBoxes) {
        if (lx < b.x + b.w && lx + lw > b.x && ly - lh < b.y && ly > b.y - b.h) return false;
      }
      drawn3dBoxes.push({ x: lx, y: ly, w: lw, h: lh });
      return true;
    };

    const drawPlaneGrid = (radius, ringRadii, ringLabels = null) => {
      ctx.lineWidth = 1;
      ringRadii.forEach((gr, idx) => {
        ctx.strokeStyle = "rgba(148, 178, 255, 0.14)";
        ctx.beginPath();
        for (let k = 0; k <= 64; k++) {
          const a = (k / 64) * Math.PI * 2;
          const pt = project3D(Math.cos(a) * gr, Math.sin(a) * gr, 0, canvas);
          if (k === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.stroke();
        if (ringLabels && ringLabels[idx]) {
          const lp = project3D(0, -gr, 0, canvas);
          ctx.fillStyle = "rgba(148, 178, 255, 0.45)";
          ctx.font = "10px ui-monospace, monospace";
          ctx.fillText(ringLabels[idx], lp.sx + 4, lp.sy + 10);
        }
      });
      const p1 = project3D(-radius, 0, 0, canvas);
      const p2 = project3D(radius, 0, 0, canvas);
      const p3 = project3D(0, -radius, 0, canvas);
      const p4 = project3D(0, radius, 0, canvas);
      ctx.strokeStyle = "rgba(148, 178, 255, 0.16)";
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy);
      ctx.moveTo(p3.sx, p3.sy); ctx.lineTo(p4.sx, p4.sy);
      ctx.stroke();
    };

    // BRANCH A: FOCUSED STAR SYSTEM 3D VIEW (Solar System OR any of the 104 other stars)
    if (state.focusedStarId) {
      const fstar = STAR_BY_ID.get(state.focusedStarId) || STAR_BY_ID.get("star_sun");
      const sysScale = getSystemScale(fstar);
      const plist = PLANETS_BY_STAR.get(fstar.id) || [];

      if (sysScale.isSolar) {
        drawPlaneGrid(
          35,
          [auToVis(0.4), auToVis(1.0), auToVis(5.2), auToVis(19.2), auToVis(30.1)],
          ["0.4 AU", "1.0 AU", "5.2 AU", "19.2 AU", "30.1 AU"]
        );
      } else {
        drawPlaneGrid(34, [8, 16, 24, 32]);
      }

      // Shaded Optimistic & Conservative Habitable Zone on z = 0 orbital plane
      const drawHzAnnulus = (minAu, maxAu, fillStyle) => {
        if (!minAu || !maxAu || maxAu <= minAu) return;
        const rIn = sysScale.auToR(minAu);
        const rOut = sysScale.auToR(maxAu);
        ctx.fillStyle = fillStyle;
        ctx.beginPath();
        for (let k = 0; k <= 64; k++) {
          const a = (k / 64) * Math.PI * 2;
          const pt = project3D(Math.cos(a) * rOut, Math.sin(a) * rOut, 0, canvas);
          if (k === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        }
        for (let k = 64; k >= 0; k--) {
          const a = (k / 64) * Math.PI * 2;
          const pt = project3D(Math.cos(a) * rIn, Math.sin(a) * rIn, 0, canvas);
          ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.closePath();
        ctx.fill();
      };
      drawHzAnnulus(fstar.hzOptMinAu, fstar.hzOptMaxAu, "rgba(34, 211, 238, 0.10)");
      drawHzAnnulus(fstar.hzConMinAu, fstar.hzConMaxAu, "rgba(16, 185, 129, 0.19)");

      // Host star at (0, 0, 0)
      const sCol = SPECTRAL_COLORS[fstar.spectralBucket] || "#ffe484";
      const sProj = project3D(0, 0, 0, canvas);
      drawQueue.push({
        depth: sProj.depth,
        draw: () => {
          const r = 8.5;
          const corona = ctx.createRadialGradient(sProj.sx, sProj.sy, 2, sProj.sx, sProj.sy, r * 2.8);
          corona.addColorStop(0, "#fff");
          corona.addColorStop(0.4, sCol);
          corona.addColorStop(1, "transparent");
          ctx.fillStyle = corona;
          ctx.beginPath();
          ctx.arc(sProj.sx, sProj.sy, r * 2.8, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = sCol;
          ctx.beginPath();
          ctx.arc(sProj.sx, sProj.sy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#fde68a";
          ctx.font = "700 11.5px -apple-system, sans-serif";
          ctx.fillText(fstar.isSolarSystem ? "Sol (Sun)" : fstar.name, sProj.sx + 11, sProj.sy - 8);
        },
        hit: { item: fstar, sx: sProj.sx, sy: sProj.sy, r: 14 },
      });

      let moonIdx = 0;
      plist.forEach((p, idx) => {
        const matches = planetMatchesFilter(p);
        if (isolate && !matches) return;
        const isMoon =
          sysScale.isSolar &&
          p.planetClass === "dwarf_moon" &&
          (p.name.includes("Europa") || p.name.includes("Enceladus") || p.name.includes("Titan"));
        const E0 = sysScale.isSolar
          ? solarMeanAnomalyAngle(p, isMoon ? ++moonIdx : 0)
          : ((idx / Math.max(1, plist.length)) * Math.PI * 2 + 0.5) % (Math.PI * 2);

        const pos3 = systemOrbitalPoint(p, fstar, sysScale, E0, realistic, true, isMoon ? moonIdx : idx);
        const scr = project3D(pos3.wx, pos3.wy, pos3.wz, canvas);
        const baseProj = project3D(pos3.wx, pos3.wy, 0, canvas);
        const alpha = activeFilter ? (matches ? 1 : 0.16) : 1;

        if (!isMoon) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.strokeStyle =
            p.id === "pl_pluto"
              ? "rgba(244, 114, 182, 0.58)"
              : p.id === "pl_earth"
              ? "rgba(59, 130, 246, 0.72)"
              : p.habitability === "conservative"
              ? "rgba(16, 185, 129, 0.58)"
              : p.habitability === "optimistic"
              ? "rgba(34, 211, 238, 0.50)"
              : p.id === "pl_mercury"
              ? "rgba(251, 191, 36, 0.5)"
              : "rgba(148, 178, 255, 0.28)";
          ctx.lineWidth = p.id === "pl_earth" || p.id === "pl_pluto" || p.habitability === "conservative" ? 1.5 : 0.9;
          ctx.beginPath();
          for (let k = 0; k <= 64; k++) {
            const pt3 = systemOrbitalPoint(p, fstar, sysScale, (k / 64) * Math.PI * 2, realistic, true, idx);
            const sp = project3D(pt3.wx, pt3.wy, pt3.wz, canvas);
            if (k === 0) ctx.moveTo(sp.sx, sp.sy);
            else ctx.lineTo(sp.sx, sp.sy);
          }
          ctx.stroke();
          ctx.restore();
        }

        const pr =
          p.id === "pl_earth" || p.habitability === "conservative" || p.habitability === "optimistic"
            ? 5.4
            : p.planetClass === "gas_giant"
            ? 6.0
            : isMoon
            ? 3.2
            : 4.2;
        const col =
          p.id === "pl_mars"
            ? "#f97316"
            : p.id === "pl_venus"
            ? "#fcd34d"
            : p.id === "pl_jupiter"
            ? "#fdba74"
            : p.id === "pl_saturn"
            ? "#fde68a"
            : HAB_META[p.habitability]?.color || "#94a3b8";

        drawQueue.push({
          depth: scr.depth,
          draw: () => {
            ctx.save();
            ctx.globalAlpha = alpha;
            if (Math.hypot(scr.sx - baseProj.sx, scr.sy - baseProj.sy) > 2) {
              ctx.strokeStyle = pos3.wz >= 0 ? "rgba(56, 189, 248, 0.45)" : "rgba(244, 114, 182, 0.45)";
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(scr.sx, scr.sy);
              ctx.lineTo(baseProj.sx, baseProj.sy);
              ctx.stroke();
              ctx.setLineDash([]);
            }
            if (state.selectedId === p.id || (activeFilter && matches)) {
              ctx.strokeStyle = state.selectedId === p.id ? "#fbbf24" : col;
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.arc(scr.sx, scr.sy, pr + 3.5, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, pr, 0, Math.PI * 2);
            ctx.fill();

            if (!isMoon) {
              const suffix = sysScale.isSolar && p.inclinationDeg
                ? ` (${p.inclinationDeg.toFixed(1)}°)`
                : !sysScale.isSolar && p.semiMajorAu
                ? ` (${p.semiMajorAu} AU${realistic && p.eccentricity && p.eccentricity >= 0.05 ? `, e=${p.eccentricity.toFixed(2)}` : ""})`
                : "";
              const lbl = p.name.replace(" (Dwarf Planet)", "") + suffix;
              ctx.font = "10.5px -apple-system, sans-serif";
              const lw = ctx.measureText(lbl).width;
              const lx = scr.sx + pr + 5;
              const ly = scr.sy + 3;
              if (p.id === "pl_earth" || p.id === "pl_pluto" || state.selectedId === p.id || !sysScale.isSolar || canPlace3DLabel(lx, ly, lw + 4, 13)) {
                ctx.fillStyle = "#e2e8f0";
                ctx.fillText(lbl, lx, ly);
              }
            }
            ctx.restore();
          },
          hit: { item: p, sx: scr.sx, sy: scr.sy, r: Math.max(9, pr + 5) },
        });
      });

    // BRANCH B: FOCUSED EXTERNAL GALAXY 3D VIEW
    } else if (state.focusedGalaxyId) {
      const fgal = GALAXY_BY_ID.get(state.focusedGalaxyId);
      drawPlaneGrid(85, [25, 50, 75]);
      const gProj = project3D(0, 0, 0, canvas);
      const haloR = Math.max(85, 78 * state.cam3d.zoom);
      const grad = ctx.createRadialGradient(gProj.sx, gProj.sy, 4, gProj.sx, gProj.sy, haloR);
      grad.addColorStop(0, "rgba(233, 213, 255, 0.36)");
      grad.addColorStop(0.55, "rgba(167, 139, 250, 0.14)");
      grad.addColorStop(1, "rgba(167, 139, 250, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gProj.sx, gProj.sy, haloR, 0, Math.PI * 2);
      ctx.fill();

      if (fgal) {
        ctx.fillStyle = "#ede9fe";
        ctx.font = "700 12px -apple-system, sans-serif";
        ctx.fillText(`${fgal.name} (${fgal.distanceLabel})`, gProj.sx - 90, gProj.sy - 14);
        hits3d.push({ item: fgal, sx: gProj.sx, sy: gProj.sy, r: 22 });
      }

      const memberStars = DATA.stars.filter((s) => s.galaxyId === state.focusedGalaxyId);
      memberStars.forEach((s, idx) => {
        const ang = (idx / Math.max(1, memberStars.length)) * Math.PI * 2 + 0.6;
        const sx3 = Math.cos(ang) * 38;
        const sy3 = Math.sin(ang) * 38;
        const sz3 = 8 * (idx % 2 === 0 ? 1 : -1);
        const scr = project3D(sx3, sy3, sz3, canvas);
        const baseP = project3D(sx3, sy3, 0, canvas);
        const col = SPECTRAL_COLORS[s.spectralBucket] || "#ffe484";

        drawQueue.push({
          depth: scr.depth,
          draw: () => {
            ctx.strokeStyle = "rgba(196, 181, 253, 0.45)";
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(scr.sx, scr.sy);
            ctx.lineTo(baseP.sx, baseP.sy);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.font = "600 11px -apple-system, sans-serif";
            ctx.fillText(s.name, scr.sx + 10, scr.sy + 4);

            const plist = PLANETS_BY_STAR.get(s.id) || [];
            plist.forEach((p, pidx) => {
              const pa = (pidx / plist.length) * Math.PI * 2 - 0.5;
              const px = scr.sx + Math.cos(pa) * 16;
              const py = scr.sy + Math.sin(pa) * 16;
              ctx.fillStyle = HAB_META[p.habitability]?.color || "#f472b6";
              ctx.beginPath();
              ctx.arc(px, py, 4.2, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = "#fbcfe8";
              ctx.font = "10.5px -apple-system, sans-serif";
              ctx.fillText(p.name, px + 7, py + 3);
              hits3d.push({ item: p, sx: px, sy: py, r: 11 });
            });
          },
          hit: { item: s, sx: scr.sx, sy: scr.sy, r: 12 },
        });
      });

      const galPlanets3d = fgal ? DATA.planets.filter((p) => p.galaxyId === fgal.id) : [];
      if (fgal && galPlanets3d.length === 0) {
        drawQueue.push({
          depth: -99999,
          draw: () => {
            ctx.save();
            ctx.fillStyle = "rgba(196, 181, 253, 0.88)";
            ctx.font = "11.5px -apple-system, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(
              "No planets detected yet at this distance — showing real landmark stars & clusters",
              w / 2,
              h - 58
            );
            ctx.restore();
          },
        });
      }

    // BRANCH C: CONTINUOUS 3D INTERSTELLAR / MILKY WAY / EXTRAGALACTIC VIEW (ALL 105 STARS + ALL 12 GALAXIES)
    } else {
      drawPlaneGrid(
        worldDistFromLy(52850),
        [worldDistFromLy(5), worldDistFromLy(15), worldDistFromLy(100), worldDistFromLy(5000), worldDistFromLy(52850)],
        ["5 ly", "15 ly", "100 ly", "5k ly (All 81 HZ)", "52.8 kly (Milky Way)"]
      );

      // Soft Milky Way enclosing disk halo & Galactic Center (Sgr A*)
      const sgrPos = project3D(worldDistFromLy(26670), 0, 0, canvas);
      const mwEdgePos = project3D(worldDistFromLy(26670) + worldDistFromLy(52850), 0, 0, canvas);
      const mwPx = Math.max(40, Math.hypot(mwEdgePos.sx - sgrPos.sx, mwEdgePos.sy - sgrPos.sy));
      if (mwPx > 25 && mwPx < w * 4) {
        const mwGrad = ctx.createRadialGradient(sgrPos.sx, sgrPos.sy, 4, sgrPos.sx, sgrPos.sy, mwPx);
        mwGrad.addColorStop(0, "rgba(251, 191, 36, 0.14)");
        mwGrad.addColorStop(0.5, "rgba(167, 139, 250, 0.06)");
        mwGrad.addColorStop(1, "rgba(139, 92, 246, 0)");
        ctx.fillStyle = mwGrad;
        ctx.beginPath();
        ctx.arc(sgrPos.sx, sgrPos.sy, mwPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fbbf24";
        ctx.beginPath();
        ctx.arc(sgrPos.sx, sgrPos.sy, 3.2, 0, Math.PI * 2);
        ctx.fill();
        if (realistic && mwPx > 60 && mwPx < w * 4) {
          const rOrb = worldDistFromLy(26670);
          ctx.save();
          ctx.strokeStyle = "rgba(251, 191, 36, 0.42)";
          ctx.lineWidth = 1.2;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          for (let k = 0; k <= 72; k++) {
            const a = (k / 72) * Math.PI * 2;
            const pt = project3D(rOrb + Math.cos(a) * rOrb, Math.sin(a) * rOrb, 0, canvas);
            if (k === 0) ctx.moveTo(pt.sx, pt.sy);
            else ctx.lineTo(pt.sx, pt.sy);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          const topPt = project3D(rOrb, -rOrb, 0, canvas);
          ctx.fillStyle = "rgba(253, 230, 138, 0.85)";
          ctx.font = "10px -apple-system, sans-serif";
          ctx.fillText("Sun Galactic Orbit (~230 Myr)", topPt.sx + 6, topPt.sy);
          ctx.restore();
        }
      }

      // Render ALL 105 stars continuously (zero maxLy hiding so all 81 HZ candidates are always reachable!)
      for (const s of DATA.stars) {
        if (s.galaxyId !== "gal_milky_way") continue;
        const sMatches = starMatchesFilter(s);
        if (isolate && !sMatches) continue;
        const pos = starWorldPos(s);
        const scr = project3D(pos.wx, pos.wy, pos.wz, canvas);
        if (scr.sx < -100 || scr.sx > w + 100 || scr.sy < -100 || scr.sy > h + 100) continue;
        const baseProj = project3D(pos.wx, pos.wy, 0, canvas);

        const alpha = activeFilter ? (sMatches ? 1 : 0.14) : 1;
        const col = SPECTRAL_COLORS[s.spectralBucket] || "#ffe484";
        const r = s.isSolarSystem ? 6.5 : s.habitableCount > 0 ? 4.8 : 3.5;

        drawQueue.push({
          depth: scr.depth,
          draw: () => {
            ctx.save();
            ctx.globalAlpha = alpha;
            if (!s.isSolarSystem && Math.hypot(scr.sx - baseProj.sx, scr.sy - baseProj.sy) > 1.5) {
              ctx.strokeStyle = pos.wz >= 0 ? "rgba(56, 189, 248, 0.30)" : "rgba(167, 139, 250, 0.30)";
              ctx.lineWidth = 0.9;
              ctx.beginPath();
              ctx.moveTo(scr.sx, scr.sy);
              ctx.lineTo(baseProj.sx, baseProj.sy);
              ctx.stroke();
            }
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, r, 0, Math.PI * 2);
            ctx.fill();
            if (state.selectedId === s.id || (activeFilter && sMatches) || (s.habitableCount > 0 && !s.isSolarSystem)) {
              ctx.strokeStyle =
                state.selectedId === s.id
                  ? "#fbbf24"
                  : activeFilter && sMatches
                  ? "#22d3ee"
                  : "rgba(16, 185, 129, 0.72)";
              ctx.lineWidth = activeFilter && sMatches ? 1.8 : 1.2;
              ctx.beginPath();
              ctx.arc(scr.sx, scr.sy, r + 3.2, 0, Math.PI * 2);
              ctx.stroke();
            }
            if (s.isSolarSystem || s.isNearby || s.habitableCount >= 2 || state.selectedId === s.id || (activeFilter && sMatches) || state.cam3d.zoom > 1.35) {
              const lbl = s.isSolarSystem ? "Sol (Sun)" : s.name;
              ctx.font = "10.5px -apple-system, sans-serif";
              const lw = ctx.measureText(lbl).width;
              const lx = scr.sx + r + 5;
              const ly = scr.sy + 3;
              if (s.isSolarSystem || state.selectedId === s.id || canPlace3DLabel(lx, ly, lw + 4, 13)) {
                ctx.fillStyle = s.isSolarSystem ? "#fde68a" : activeFilter && sMatches ? "#ffffff" : "#cbd5e1";
                ctx.fillText(lbl, lx, ly);
              }
            }
            ctx.restore();
          },
          hit: { item: s, sx: scr.sx, sy: scr.sy, r: Math.max(9, r + 4) },
        });
      }

      // External Galaxies as soft 3D halos
      for (const g of DATA.galaxies) {
        if (g.id === "gal_milky_way") continue;
        const matches = galaxyMatchesFilter(g);
        if (isolate && !matches) continue;
        const gpos = galaxyWorldPos(g);
        const scr = project3D(gpos.wx, gpos.wy, gpos.wz, canvas);
        if (scr.sx < -140 || scr.sx > w + 140 || scr.sy < -140 || scr.sy > h + 140) continue;
        const baseProj = project3D(gpos.wx, gpos.wy, 0, canvas);
        const alpha = activeFilter ? (matches ? 1 : 0.16) : 1;

        drawQueue.push({
          depth: scr.depth,
          draw: () => {
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = gpos.wz >= 0 ? "rgba(196, 181, 253, 0.38)" : "rgba(244, 114, 182, 0.38)";
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(scr.sx, scr.sy);
            ctx.lineTo(baseProj.sx, baseProj.sy);
            ctx.stroke();
            ctx.setLineDash([]);

            const gr = 18;
            const grad = ctx.createRadialGradient(scr.sx, scr.sy, 2, scr.sx, scr.sy, gr);
            grad.addColorStop(0, "rgba(233, 213, 255, 0.68)");
            grad.addColorStop(1, "rgba(167, 139, 250, 0)");
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, gr, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = state.selectedId === g.id ? "#fbbf24" : "rgba(196, 181, 253, 0.5)";
            ctx.beginPath();
            ctx.arc(scr.sx, scr.sy, 13, 0, Math.PI * 2);
            ctx.stroke();

            ctx.font = "600 11px -apple-system, sans-serif";
            const lw = ctx.measureText(g.shortName).width;
            const lx = scr.sx + 16;
            const ly = scr.sy + 4;
            if (state.selectedId === g.id || canPlace3DLabel(lx, ly, lw + 4, 13)) {
              ctx.fillStyle = "#ede9fe";
              ctx.fillText(g.shortName, lx, ly);
            }
            ctx.restore();
          },
          hit: { item: g, sx: scr.sx, sy: scr.sy, r: 18 },
        });
      }
    }

    // Painter's algorithm: back-to-front draw, front-to-back hit test
    drawQueue.sort((a, b) => a.depth - b.depth);
    for (const q of drawQueue) {
      q.draw();
    }
    for (let i = drawQueue.length - 1; i >= 0; i--) {
      if (drawQueue[i].hit) hits3d.push(drawQueue[i].hit);
    }

    state.hitTargets3d = hits3d;
    ctx.restore();
  }

  function fHasPlanetFilter() {
    const f = state.filters;
    return f.hab.size > 0 || f.pclass.size > 0 || f.disc.size > 0 || f.minEsi > 0;
  }

  // ---------- Kopparapu Habitable Zone Chart Rendering ----------
  function kopparapuSeff(teff) {
    const t = Math.min(Math.max(teff, 2600), 7200) - 5780;
    const calc = ([s0, a, b, c, d]) => s0 + a * t + b * t * t + c * t * t * t + d * t * t * t * t;
    return {
      recentVenus: calc([1.776, 2.136e-4, 2.533e-8, -1.332e-11, -3.097e-15]),
      runawayGH: calc([1.107, 1.332e-4, 1.580e-8, -8.308e-12, -1.931e-15]),
      maxGH: calc([0.356, 6.171e-5, 1.698e-9, -3.198e-12, -5.575e-16]),
      earlyMars: calc([0.320, 5.547e-5, 1.526e-9, -2.874e-12, -5.011e-16]),
    };
  }

  function renderHzChart() {
    const canvas = $("#hz-canvas");
    if (!canvas || state.view !== "hz") return;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#060b1c";
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 74, r: 106, t: 30, b: 56 };
    const pw = Math.max(120, w - pad.l - pad.r);
    const ph = Math.max(120, h - pad.t - pad.b);

    const { xMin, xMax, yMin, yMax } = state.hzCam;
    const logMin = Math.log10(xMin);
    const logMax = Math.log10(xMax);

    // Reversed log X axis: hotter/higher flux on left, cooler/lower flux on right
    const fluxToX = (flux) => {
      const lf = Math.log10(Math.max(0.01, flux));
      return pad.l + ((logMax - lf) / (logMax - logMin)) * pw;
    };
    const teffToY = (teff) => pad.t + ((yMax - teff) / (yMax - yMin)) * ph;

    // Spectral bands background
    const bands = [
      { label: "M-Dwarf", t0: 2400, t1: 3700, col: "rgba(255, 107, 74, 0.06)" },
      { label: "K-Dwarf", t0: 3700, t1: 5200, col: "rgba(255, 176, 102, 0.05)" },
      { label: "G-Dwarf (Sun)", t0: 5200, t1: 6000, col: "rgba(255, 228, 132, 0.06)" },
      { label: "F-Star", t0: 6000, t1: 7200, col: "rgba(255, 246, 229, 0.04)" },
    ];
    ctx.font = "11px -apple-system, sans-serif";
    for (const b of bands) {
      const yTop = Math.max(pad.t, teffToY(b.t1));
      const yBot = Math.min(pad.t + ph, teffToY(b.t0));
      if (yBot <= yTop) continue;
      ctx.fillStyle = b.col;
      ctx.fillRect(pad.l, yTop, pw, yBot - yTop);
      ctx.fillStyle = "rgba(180, 198, 232, 0.7)";
      ctx.fillText(b.label, pad.l + pw + 8, (yTop + yBot) / 2 + 4);
    }

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Draw Kopparapu Optimistic & Conservative shaded polygons
    const temps = [];
    for (let t = 2500; t <= 7200; t += 100) temps.push(t);

    // Optimistic HZ polygon
    ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
    ctx.beginPath();
    temps.forEach((t, i) => {
      const x = fluxToX(kopparapuSeff(t).recentVenus);
      const y = teffToY(t);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = temps.length - 1; i >= 0; i--) {
      const t = temps[i];
      ctx.lineTo(fluxToX(kopparapuSeff(t).earlyMars), teffToY(t));
    }
    ctx.closePath();
    ctx.fill();

    // Conservative HZ polygon
    ctx.fillStyle = "rgba(16, 185, 129, 0.24)";
    ctx.beginPath();
    temps.forEach((t, i) => {
      const x = fluxToX(kopparapuSeff(t).runawayGH);
      const y = teffToY(t);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = temps.length - 1; i >= 0; i--) {
      const t = temps[i];
      ctx.lineTo(fluxToX(kopparapuSeff(t).maxGH), teffToY(t));
    }
    ctx.closePath();
    ctx.fill();

    // Boundary curve lines
    const boundaries = [
      { key: "recentVenus", col: "rgba(34, 211, 238, 0.6)", dash: [4, 4] },
      { key: "runawayGH", col: "rgba(16, 185, 129, 0.9)", dash: [] },
      { key: "maxGH", col: "rgba(16, 185, 129, 0.9)", dash: [] },
      { key: "earlyMars", col: "rgba(34, 211, 238, 0.6)", dash: [4, 4] },
    ];
    for (const bd of boundaries) {
      ctx.strokeStyle = bd.col;
      ctx.lineWidth = 1.6;
      ctx.setLineDash(bd.dash);
      ctx.beginPath();
      temps.forEach((t, i) => {
        const x = fluxToX(kopparapuSeff(t)[bd.key]);
        const y = teffToY(t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Grid lines
    const fluxTicks = [3.0, 2.0, 1.5, 1.0, 0.7, 0.5, 0.3, 0.2];
    ctx.strokeStyle = "rgba(148, 178, 255, 0.12)";
    ctx.lineWidth = 1;
    for (const ft of fluxTicks) {
      const gx = fluxToX(ft);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let tt = 2500; tt <= 7000; tt += 500) {
      const gy = teffToY(tt);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Plot Earth, Venus, Mars + all potentially habitable exoplanets
    const activeFilter = hasAnyActiveFilter();
    const isolate = state.filterMode === "isolate" && activeFilter;
    const hzHits = [];
    const hzLabelBoxes = [];
    const canPlaceHzLabel = (lx, ly, lw, lh) => {
      for (const b of hzLabelBoxes) {
        if (lx < b.x + b.w && lx + lw > b.x && ly - lh < b.y && ly > b.y - b.h) return false;
      }
      hzLabelBoxes.push({ x: lx, y: ly, w: lw, h: lh });
      return true;
    };

    const candidates = DATA.planets.filter((p) => {
      if (p.id === "pl_earth" || p.id === "pl_venus" || p.id === "pl_mars") return true;
      return p.habitability === "conservative" || p.habitability === "optimistic";
    });

    for (const p of candidates) {
      if (p.insolEarth === null || p.insolEarth === undefined) continue;
      const star = STAR_BY_ID.get(p.starId);
      const teff = star?.teffK;
      if (!teff) continue;
      const matches = planetMatchesFilter(p);
      if (isolate && !matches) continue;

      const px = fluxToX(p.insolEarth);
      const py = teffToY(teff);
      const r = Math.max(4, Math.min(11, (p.radiusRe || 1.3) * 4.2));
      const col = p.id === "pl_mars" ? "#f97316" : p.id === "pl_venus" ? "#fcd34d" : HAB_META[p.habitability]?.color || "#94a3b8";

      ctx.globalAlpha = activeFilter ? (matches ? 1 : 0.16) : 0.92;
      if (p.id === "pl_earth" || state.selectedId === p.id || (activeFilter && matches)) {
        ctx.strokeStyle = p.id === "pl_earth" || state.selectedId === p.id ? "#fbbf24" : col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(6, 10, 24, 0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();

      const keyLabel = p.id === "pl_earth" || p.id === "pl_venus" || p.id === "pl_mars" || p.name === "Proxima Cen b" || p.name === "TRAPPIST-1 e" || p.name === "Kepler-186 f" || p.name === "Kepler-442 b" || p.name === "Kepler-452 b" || p.name === "TOI-700 d" || p.name === "K2-18 b" || state.selectedId === p.id;
      if (keyLabel) {
        ctx.font = "600 10.5px -apple-system, sans-serif";
        const lw = ctx.measureText(p.name).width;
        const lx = px + r + 5;
        const ly = p.id === "pl_earth" ? py - r - 4 : py + 3;
        if (p.id === "pl_earth" || state.selectedId === p.id || canPlaceHzLabel(lx, ly, lw + 4, 13)) {
          ctx.fillStyle = p.id === "pl_earth" ? "#93c5fd" : "#f1f5f9";
          ctx.fillText(p.name, lx, ly);
        }
      }

      ctx.globalAlpha = 1;
      hzHits.push({ item: p, sx: px, sy: py, r: r + 5 });
    }

    ctx.restore(); // end clip

    // Axes border & labels
    ctx.strokeStyle = "rgba(148, 178, 255, 0.35)";
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "11px ui-monospace, monospace";
    for (const ft of fluxTicks) {
      const gx = fluxToX(ft);
      if (gx >= pad.l && gx <= pad.l + pw) {
        ctx.fillText(ft.toString(), gx - 10, pad.t + ph + 16);
      }
    }
    for (let tt = 2500; tt <= 7000; tt += 500) {
      const gy = teffToY(tt);
      if (gy >= pad.t && gy <= pad.t + ph) {
        ctx.fillText(`${tt} K`, 14, gy + 4);
      }
    }

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 12px -apple-system, sans-serif";
    ctx.fillText("Stellar Insolation Flux S⊕ (Earth = 1.0  ← Hotter | Cooler →)", pad.l + pw * 0.28, h - 14);
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.65);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("Host Star Temperature (K)", 0, 0);
    ctx.restore();

    state.hzHitTargets = hzHits;
    ctx.restore();
  }

  // ---------- Procedural Celestial Fallback & Mini-Orrery ----------
  function drawProceduralBody(canvas, item) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Starfield backdrop
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.65);
    bg.addColorStop(0, "#121f42");
    bg.addColorStop(1, "#040712");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(226, 238, 255, ${0.2 + (i % 5) * 0.12})`;
      ctx.fillRect(((i * 97) % w), ((i * 193) % h), 1.3, 1.3);
    }

    const cx = w * 0.5;
    const cy = h * 0.5;

    if (item.type === "star") {
      const col = SPECTRAL_COLORS[item.spectralBucket] || "#ffe484";
      const r = 46;
      const corona = ctx.createRadialGradient(cx, cy, r * 0.5, cx, cy, r * 2.1);
      corona.addColorStop(0, "#ffffff");
      corona.addColorStop(0.35, col);
      corona.addColorStop(1, "transparent");
      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      const disc = ctx.createRadialGradient(cx - 12, cy - 12, 4, cx, cy, r);
      disc.addColorStop(0, "#ffffff");
      disc.addColorStop(0.5, col);
      disc.addColorStop(1, col);
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    if (item.type === "galaxy") {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.35);
      for (let arm = 0; arm < 2; arm++) {
        ctx.strokeStyle = "rgba(196, 181, 253, 0.45)";
        ctx.lineWidth = 7;
        ctx.beginPath();
        for (let t = 0; t < 3.4; t += 0.12) {
          const rad = 8 + t * 22;
          const ang = t * 1.4 + arm * Math.PI;
          const x = Math.cos(ang) * rad;
          const y = Math.sin(ang) * rad * 0.55;
          if (t === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      const core = ctx.createRadialGradient(0, 0, 2, 0, 0, 38);
      core.addColorStop(0, "#fffbeb");
      core.addColorStop(0.5, "rgba(196, 181, 253, 0.6)");
      core.addColorStop(1, "transparent");
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, 38, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    // Planet procedural sphere shaded by temperature & class
    const r = 52;
    const teq = item.tempEqK || 255;
    let cLight = "#38bdf8";
    let cDark = "#0f172a";
    let cLand = "#10b981";

    if (item.planetClass === "gas_giant") {
      cLight = "#fbbf24";
      cDark = "#78350f";
    } else if (item.planetClass === "sub_neptune") {
      cLight = "#38bdf8";
      cDark = "#1e3a8a";
    } else if (teq > 340) {
      cLight = "#fb923c";
      cDark = "#431407";
      cLand = "#ea580c";
    } else if (teq < 200) {
      cLight = "#e0f2fe";
      cDark = "#1e293b";
      cLand = "#93c5fd";
    }

    // Atmospheric rim glow
    const atmo = ctx.createRadialGradient(cx, cy, r * 0.85, cx, cy, r * 1.24);
    atmo.addColorStop(0, "transparent");
    atmo.addColorStop(0.6, "rgba(56, 189, 248, 0.28)");
    atmo.addColorStop(1, "transparent");
    ctx.fillStyle = atmo;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.24, 0, Math.PI * 2);
    ctx.fill();

    // Sphere base
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const grad = ctx.createRadialGradient(cx - 22, cy - 22, 6, cx + 10, cy + 10, r * 1.45);
    grad.addColorStop(0, cLight);
    grad.addColorStop(0.65, cDark);
    grad.addColorStop(1, "#020617");
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    // Subtle bands or continents
    ctx.fillStyle = item.planetClass === "gas_giant" || item.planetClass === "sub_neptune"
      ? "rgba(255,255,255,0.12)"
      : `${cLand}44`;
    for (let b = -2; b <= 2; b++) {
      ctx.beginPath();
      ctx.ellipse(cx + b * 11, cy + b * 15, 28, 8, 0.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // Day-night terminator shadow
    const shadow = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
    shadow.addColorStop(0, "transparent");
    shadow.addColorStop(0.62, "rgba(2, 6, 23, 0.25)");
    shadow.addColorStop(1, "rgba(2, 6, 23, 0.88)");
    ctx.fillStyle = shadow;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
  }

  function drawMiniOrrery(canvas, star, selectedPlanetId) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#060a18";
    ctx.fillRect(0, 0, w, h);

    const planets = (PLANETS_BY_STAR.get(star.id) || []).filter((p) => p.semiMajorAu && p.semiMajorAu > 0);

    // Realistic Top-Down Elliptical Mini-Orrery mode
    if (state.orbitMode === "realistic" && planets.length > 0) {
      const cx = w * 0.5;
      const cy = h * 0.5;
      const maxAu = Math.max(star.hzOptMaxAu || 0.5, ...planets.map((p) => p.semiMajorAu * (1 + (p.eccentricity || 0))), 0.05) * 1.15;
      const minAu = Math.min(star.hzOptMinAu || 0.05, ...planets.map((p) => p.semiMajorAu), 0.01) * 0.6;
      const logMin = Math.log10(Math.max(0.004, minAu));
      const logMax = Math.log10(Math.max(0.1, maxAu));
      const maxR = Math.min(w, h) * 0.44;
      const auToR = (au) => 10 + ((Math.log10(Math.max(0.004, au)) - logMin) / Math.max(0.1, logMax - logMin)) * (maxR - 10);

      if (star.hzOptMinAu && star.hzOptMaxAu) {
        const r1 = auToR(star.hzOptMinAu);
        const r2 = auToR(star.hzOptMaxAu);
        ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
        ctx.beginPath();
        ctx.arc(cx, cy, r2, 0, Math.PI * 2);
        ctx.arc(cx, cy, r1, 0, Math.PI * 2, true);
        ctx.fill();
      }
      if (star.hzConMinAu && star.hzConMaxAu) {
        const r1 = auToR(star.hzConMinAu);
        const r2 = auToR(star.hzConMaxAu);
        ctx.fillStyle = "rgba(16, 185, 129, 0.24)";
        ctx.beginPath();
        ctx.arc(cx, cy, r2, 0, Math.PI * 2);
        ctx.arc(cx, cy, r1, 0, Math.PI * 2, true);
        ctx.fill();
      }

      const sCol = SPECTRAL_COLORS[star.spectralBucket] || "#ffe484";
      ctx.fillStyle = sCol;
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fill();

      const hits = [];
      planets.forEach((p, idx) => {
        const e = Math.min(0.65, p.eccentricity || 0);
        const rp = auToR(p.semiMajorAu * (1 - e));
        const ra = auToR(p.semiMajorAu * (1 + e));
        const a = (rp + ra) / 2;
        const c = (ra - rp) / 2;
        const b = Math.sqrt(Math.max(4, a * a - c * c));
        const rot = ((p.argPeriDeg || idx * 55) * Math.PI) / 180;
        const ang = (idx / planets.length) * Math.PI * 2;
        const xo = a * Math.cos(ang) - c;
        const yo = b * Math.sin(ang);
        const px = cx + xo * Math.cos(rot) - yo * Math.sin(rot);
        const py = cy + xo * Math.sin(rot) + yo * Math.cos(rot);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.strokeStyle = p.id === selectedPlanetId ? "rgba(251, 191, 36, 0.7)" : "rgba(148, 178, 255, 0.28)";
        ctx.lineWidth = p.id === selectedPlanetId ? 1.4 : 0.8;
        ctx.beginPath();
        ctx.ellipse(-c, 0, a, b, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        const col = HAB_META[p.habitability]?.color || "#94a3b8";
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, p.id === selectedPlanetId ? 5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
        hits.push({ id: p.id, x: px, y: py });
      });

      canvas.onclick = (ev) => {
        const rect = canvas.getBoundingClientRect();
        const mx = ((ev.clientX - rect.left) / rect.width) * w;
        const my = ((ev.clientY - rect.top) / rect.height) * h;
        for (const ht of hits) {
          if (Math.hypot(mx - ht.x, my - ht.y) < 11) {
            selectObject(ht.id);
            return;
          }
        }
      };
      return;
    }

    const maxAu = Math.max(
      star.hzOptMaxAu || 0.5,
      ...planets.map((p) => p.semiMajorAu || 0.1),
      0.05
    ) * 1.25;
    const minAu = Math.min(
      star.hzOptMinAu || 0.05,
      ...planets.map((p) => p.semiMajorAu || 0.05),
      0.01
    ) * 0.7;

    const logMin = Math.log10(Math.max(0.004, minAu));
    const logMax = Math.log10(Math.max(0.1, maxAu));
    const auToX = (au) => {
      const l = Math.log10(Math.max(0.004, au));
      return 50 + ((l - logMin) / Math.max(0.1, logMax - logMin)) * (w - 70);
    };

    // HZ shaded bands
    if (star.hzOptMinAu && star.hzOptMaxAu) {
      const x1 = auToX(star.hzOptMinAu);
      const x2 = auToX(star.hzOptMaxAu);
      ctx.fillStyle = "rgba(34, 211, 238, 0.18)";
      ctx.fillRect(x1, 10, Math.max(2, x2 - x1), h - 24);
    }
    if (star.hzConMinAu && star.hzConMaxAu) {
      const x1 = auToX(star.hzConMinAu);
      const x2 = auToX(star.hzConMaxAu);
      ctx.fillStyle = "rgba(16, 185, 129, 0.28)";
      ctx.fillRect(x1, 10, Math.max(2, x2 - x1), h - 24);
    }

    // Orbit axis
    const cy = h * 0.48;
    ctx.strokeStyle = "rgba(148, 178, 255, 0.25)";
    ctx.beginPath();
    ctx.moveTo(28, cy);
    ctx.lineTo(w - 14, cy);
    ctx.stroke();

    // Host Star on left
    const sCol = SPECTRAL_COLORS[star.spectralBucket] || "#ffe484";
    ctx.fillStyle = sCol;
    ctx.beginPath();
    ctx.arc(22, cy, 11, 0, Math.PI * 2);
    ctx.fill();

    // Planets
    ctx.font = "10px -apple-system, sans-serif";
    const hits = [];
    let lastTopX = -100;
    let lastBotX = -100;
    let idx = 0;
    for (const p of planets) {
      const px = auToX(p.semiMajorAu);
      const col = HAB_META[p.habitability]?.color || "#94a3b8";
      const pr = p.id === selectedPlanetId ? 6 : 4.5;
      if (p.id === selectedPlanetId) {
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, cy, pr + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, cy, pr, 0, Math.PI * 2);
      ctx.fill();

      const hostPrefix = star.name.split(" (")[0];
      let shortLbl = p.name.startsWith(hostPrefix) ? p.name.slice(hostPrefix.length).trim() : p.name;
      shortLbl = shortLbl.replace(" (Dwarf Planet)", "").replace(" (Jupiter II)", "").replace(" (Saturn II)", "").replace(" (Saturn VI)", "");
      const lw = ctx.measureText(shortLbl).width;
      const onTop = idx % 2 === 1;
      if (onTop && px - lastTopX > lw + 8) {
        ctx.fillStyle = p.id === selectedPlanetId ? "#fde68a" : "#cbd5e1";
        ctx.fillText(shortLbl, px - lw / 2, cy - 15);
        lastTopX = px;
      } else if (!onTop && px - lastBotX > lw + 8) {
        ctx.fillStyle = p.id === selectedPlanetId ? "#fde68a" : "#cbd5e1";
        ctx.fillText(shortLbl, px - lw / 2, cy + 20);
        lastBotX = px;
      }
      hits.push({ id: p.id, x: px, y: cy });
      idx++;
    }

    canvas.onclick = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const mx = ((ev.clientX - rect.left) / rect.width) * w;
      for (const ht of hits) {
        if (Math.abs(mx - ht.x) < 12) {
          selectObject(ht.id);
          return;
        }
      }
    };
  }

  // ---------- Inspector Rendering ----------
  function buildEarthComparisonHtml(p) {
    if (p.id === "pl_earth") {
      return `
        <div class="insp-card">
          <h4>Earth — Baseline for Human Life</h4>
          <p style="margin:0;color:#cbd5e1;font-size:12.5px;">
            Earth defines <strong>1.00 R<sub>&oplus;</sub></strong>, <strong>1.00 M<sub>&oplus;</sub></strong>,
            <strong>1.00 g</strong> gravity, <strong>1.00 S<sub>&oplus;</sub></strong> solar flux, and
            <strong>ESI 1.000</strong>. All potentially habitable exoplanets in this atlas are measured against Earth.
          </p>
        </div>
      `;
    }

    const rRatio = p.radiusRe ?? 1;
    const mRatio = p.massMe ?? 1;
    const gRatio = p.gravityG ?? 1;
    const sRatio = p.insolEarth ?? 1;
    const earthPx = 24;
    const plPx = Math.max(8, Math.min(48, earthPx * Math.pow(rRatio, 0.72)));

    const assessments = [];
    if (p.habitability === "ocean_moon") {
      assessments.push("Freezing sunlit surface (−170 to −200 °C), but tidal heating sustains subsurface liquid water oceans.");
      assessments.push("Very low surface gravity (~0.01–0.14 g); requires pressurized thermal habitats.");
    } else {
      if (p.gravityG !== null && p.gravityG !== undefined) {
        if (p.gravityG >= 0.7 && p.gravityG <= 1.5)
          assessments.push(`Comfortable surface gravity (${p.gravityG.toFixed(2)} g — within ~0.5–1.5 g human tolerance).`);
        else if (p.gravityG > 1.5)
          assessments.push(`High surface gravity (${p.gravityG.toFixed(2)} g — heavy strain on human cardiovascular & skeletal systems).`);
        else
          assessments.push(`Low gravity (${p.gravityG.toFixed(2)} g — lighter than Earth; atmosphere retention can be weaker).`);
      }
      if (p.tempSurfK) {
        const c = p.tempSurfK - 273.15;
        if (c >= -10 && c <= 45)
          assessments.push(`Estimated surface temp (${Math.round(c)} °C) overlaps liquid water & human comfort range (assuming Earth-like greenhouse).`);
        else if (c < -10)
          assessments.push(`Cold thermal regime (~${Math.round(c)} °C est.); would require stronger CO₂/H₂O greenhouse warming.`);
        else
          assessments.push(`Hot thermal regime (~${Math.round(c)} °C est.); elevated risk of moist/runaway greenhouse.`);
      }
      if (p.tidalLock)
        assessments.push("Likely tidally locked (permanent day/night sides); life may cluster in the twilight terminator ring.");
      const st = STAR_BY_ID.get(p.starId);
      if (st?.spectralBucket === "M")
        assessments.push("Orbits an M-dwarf (red dwarf): intense stellar flares & XUV radiation could strip unprotected atmospheres.");
      else if (st && (st.spectralBucket === "G" || st.spectralBucket === "K"))
        assessments.push(`Orbits a quiet, long-lived ${st.spectralBucket}-type star—favorable radiation environment.`);
      if (p.planetClass === "super_earth" || p.planetClass === "sub_neptune")
        assessments.push("Radius > 1.6 R⊕ increases the chance of a thick H₂/He envelope or deep high-pressure ocean rather than dry continents.");
    }

    const barRow = (label, valText, ratio, maxRatio = 3) => {
      const pct = ratio ? Math.min(100, Math.max(4, (ratio / maxRatio) * 100)) : 0;
      return `
        <div class="cmp-row">
          <div class="cmp-row-head">
            <span>${label}</span>
            <span class="num">${valText}</span>
          </div>
          <div class="cmp-bar-bg"><div class="cmp-bar-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    };

    return `
      <div class="insp-card">
        <h4>How ${esc(p.name)} Compares to Earth</h4>
        <div class="compare-spheres">
          <div class="sphere-box">
            <div style="width:${plPx}px;height:${plPx}px;border-radius:50%;background:radial-gradient(circle at 30% 30%, #6ee7b7, #065f46);box-shadow:0 0 12px rgba(16,185,129,0.4);"></div>
            <span>${esc(p.name)} (${p.radiusRe ? p.radiusRe.toFixed(2) + " R⊕" : "? R⊕"})</span>
          </div>
          <div class="sphere-box">
            <div style="width:${earthPx}px;height:${earthPx}px;border-radius:50%;background:radial-gradient(circle at 30% 30%, #60a5fa, #1e3a8a);box-shadow:0 0 10px rgba(59,130,246,0.45);"></div>
            <span>Earth (1.00 R⊕)</span>
          </div>
        </div>
        ${barRow("Radius vs Earth", p.radiusRe != null ? `${p.radiusRe.toFixed(2)}× Earth` : "—", p.radiusRe, 3.0)}
        ${barRow("Mass vs Earth", p.massMe != null ? `${p.massMe.toFixed(2)}× Earth` : "—", p.massMe, 8.0)}
        ${barRow("Surface Gravity", p.gravityG != null ? `${p.gravityG.toFixed(2)} g` : "—", p.gravityG, 2.5)}
        ${barRow("Stellar Flux (Sunlight)", p.insolEarth != null ? `${p.insolEarth.toFixed(2)}× Earth` : "—", p.insolEarth, 2.2)}
        ${barRow("Earth Similarity Index (ESI)", p.esi != null ? `${p.esi.toFixed(3)} / 1.00` : "—", p.esi, 1.0)}
        ${assessments.length ? `<ul class="assess-list">${assessments.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}
      </div>
    `;
  }

  function buildSunComparisonHtml(s) {
    if (s.isSolarSystem) {
      return `
        <div class="insp-card">
          <h4>The Sun — Our Benchmark Star (G2V)</h4>
          <p style="margin:0;color:#cbd5e1;font-size:12.5px;">
            Defines <strong>1.00 R<sub>☉</sub></strong>, <strong>1.00 M<sub>☉</sub></strong>,
            <strong>1.00 L<sub>☉</sub></strong>, and effective temperature <strong>5,778 K</strong>.
            K-dwarfs live longer and stay quieter; M-dwarfs are far dimmer and pull their habitable zones tightly inward.
          </p>
        </div>
      `;
    }

    const rRatio = s.radiusSolar ?? 0.5;
    const mRatio = s.massSolar ?? 0.5;
    const sunPx = 28;
    const stPx = Math.max(8, Math.min(54, sunPx * Math.pow(Math.max(0.05, rRatio), 0.45)));
    const stCol = SPECTRAL_COLORS[s.spectralBucket] || "#ffe484";

    const notes = [];
    if (s.teffK) {
      const diff = Math.round(s.teffK - 5778);
      notes.push(
        diff >= 0
          ? `Hotter than the Sun by +${diff.toLocaleString()} K (${s.spectralBucket}-type).`
          : `Cooler than the Sun by ${diff.toLocaleString()} K (${s.spectralBucket}-type).`
      );
    }
    if (s.luminositySolar != null) {
      if (s.luminositySolar < 0.05)
        notes.push(`Emits only ${(s.luminositySolar * 100).toFixed(3)}% of the Sun's light—its Habitable Zone is packed very close to the star.`);
      else if (s.luminositySolar > 2)
        notes.push(`Shines ${fmtNum(s.luminositySolar, 1)}× brighter than the Sun—pushing its Habitable Zone much farther out.`);
      else
        notes.push(`Luminosity (${s.luminositySolar.toFixed(2)} L☉) is comparable to the Sun.`);
    }
    if (s.spectralBucket === "K")
      notes.push("K-type 'Goldilocks' stars live 20–70 billion years with low UV flare stress.");
    else if (s.spectralBucket === "M")
      notes.push("M-dwarf red stars make up ~75% of Milky Way stars and live trillions of years, but flare intensely when young.");

    return `
      <div class="insp-card">
        <h4>How ${esc(s.name)} Compares to the Sun</h4>
        <div class="compare-spheres">
          <div class="sphere-box">
            <div style="width:${stPx}px;height:${stPx}px;border-radius:50%;background:radial-gradient(circle at 35% 35%, #fff, ${stCol});box-shadow:0 0 14px ${stCol};"></div>
            <span>${esc(s.name)} (${s.radiusSolar ? fmtNum(s.radiusSolar, 2) + " R☉" : "? R☉"})</span>
          </div>
          <div class="sphere-box">
            <div style="width:${sunPx}px;height:${sunPx}px;border-radius:50%;background:radial-gradient(circle at 35% 35%, #fff, #ffe484);box-shadow:0 0 12px #fbbf24;"></div>
            <span>Sun (1.00 R☉)</span>
          </div>
        </div>
        <div class="specs-grid">
          <div class="spec-cell"><div class="spec-k">Radius vs Sun</div><div class="spec-v">${s.radiusSolar != null ? fmtNum(s.radiusSolar, 3) + "× R☉" : "—"}</div></div>
          <div class="spec-cell"><div class="spec-k">Mass vs Sun</div><div class="spec-v">${s.massSolar != null ? fmtNum(s.massSolar, 3) + "× M☉" : "—"}</div></div>
          <div class="spec-cell"><div class="spec-k">Luminosity</div><div class="spec-v">${s.luminositySolar != null ? (s.luminositySolar < 0.01 ? s.luminositySolar.toExponential(2) : fmtNum(s.luminositySolar, 3)) + " L☉" : "—"}</div></div>
          <div class="spec-cell"><div class="spec-k">Temperature</div><div class="spec-v">${s.teffK ? Math.round(s.teffK).toLocaleString() + " K" : "—"}</div></div>
        </div>
        <ul class="assess-list">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
      </div>
    `;
  }

  function selectObject(id, centerMap = false) {
    const item = BY_ID.get(id);
    if (!item) return;
    state.selectedId = id;
    renderInspector(item);
    if (centerMap) centerOnObject(item);
    renderCosmicMap();
    render3DView();
    renderHzChart();
  }

  function centerOnObject(item) {
    if (state.view !== "map" && state.view !== "map3d") switchView("map");
    if (item.type === "galaxy") {
      if (item.id === "gal_milky_way") {
        returnToMilkyWay("milkyway");
      } else {
        focusExternalGalaxy(item.id);
      }
      return;
    }

    if (item.galaxyId && item.galaxyId !== "gal_milky_way") {
      focusExternalGalaxy(item.galaxyId);
      return;
    }

    if (item.type === "planet") {
      const st = STAR_BY_ID.get(item.starId);
      if (st) focusStarSystem(st.id);
    } else if (item.type === "star") {
      focusStarSystem(item.id);
    }
  }

  function renderInspector(item) {
    if (isMobileViewport()) closeSidebarDrawer();
    const drawer = $("#inspector-drawer");
    drawer.classList.remove("hidden");
    const body = $("#inspector-body");

    if (item.type === "planet") {
      $("#insp-kind-label").textContent = item.discoveryBucket === "solar_system" ? "SOLAR SYSTEM BODY" : "EXOPLANET";
      const hab = HAB_META[item.habitability] || HAB_META.none;
      const gal = GALAXY_BY_ID.get(item.galaxyId);
      const star = STAR_BY_ID.get(item.starId);
      const siblings = PLANETS_BY_STAR.get(item.starId) || [];

      body.innerHTML = `
        <div class="insp-hero" id="insp-hero-box"></div>
        <div>
          <h3 class="insp-title">${esc(item.name)}</h3>
          <div class="insp-badges">
            <span class="badge ${hab.badgeClass}">${esc(hab.label)}</span>
            <span class="badge badge-none">${esc(PCLASS_LABELS[item.planetClass] || item.planetClass)}</span>
            <span class="badge badge-galaxy">${esc(gal?.shortName || "Milky Way")}</span>
          </div>
          ${item.summary ? `<p style="margin:8px 0 0;color:#cbd5e1;font-size:12.5px;">${esc(item.summary)}</p>` : ""}
        </div>

        <div class="insp-card">
          <h4>Distance to Earth</h4>
          <div class="dist-highlight">${esc(item.earthDistLabel || fmtDistanceLy(item.distanceLy))}</div>
          <div class="dist-sub">${item.distanceLy > 0 ? esc(voyagerTimeString(item.distanceLy)) : "Inside our home Solar System"}</div>
        </div>

        ${buildEarthComparisonHtml(item)}

        ${
          star
            ? `
          <div class="insp-card">
            <h4>Host Star System: ${esc(star.name)} (${esc(star.spectralType)})</h4>
            <canvas id="insp-orrery" class="orrery-canvas" width="370" height="106"></canvas>
            <div class="orrery-pills">
              <button class="orrery-pill" data-jump="${esc(star.id)}">★ ${esc(star.name)}</button>
              ${siblings
                .map(
                  (sib) =>
                    `<button class="orrery-pill ${sib.id === item.id ? "active" : ""}" data-jump="${esc(sib.id)}">${esc(sib.name)}</button>`
                )
                .join("")}
            </div>
          </div>`
            : ""
        }

        <div class="insp-card">
          <h4>Physical &amp; Orbital Specifications</h4>
          <div class="specs-grid">
            <div class="spec-cell"><div class="spec-k">Surface Temp (Est.)</div><div class="spec-v">${fmtTemp(item.tempSurfK)}</div></div>
            <div class="spec-cell"><div class="spec-k">Equilibrium Temp</div><div class="spec-v">${fmtTemp(item.tempEqK)}</div></div>
            <div class="spec-cell"><div class="spec-k">Orbit Semi-Major Axis</div><div class="spec-v">${item.semiMajorAu != null ? item.semiMajorAu + " AU" : "—"}</div></div>
            <div class="spec-cell"><div class="spec-k">Orbital Period</div><div class="spec-v">${item.orbitalPeriodDays != null ? fmtNum(item.orbitalPeriodDays, 2) + " days" : "—"}</div></div>
            <div class="spec-cell"><div class="spec-k">Detection Method</div><div class="spec-v">${esc(item.discoveryMethod || "—")}</div></div>
            <div class="spec-cell"><div class="spec-k">Catalog Source</div><div class="spec-v">${esc(item.catalogSource || "—")}</div></div>
          </div>
          ${item.methodologyNote ? `<p style="margin:9px 0 0;font-size:11.5px;color:#a5b7d8;"><strong>Habitability Assessment:</strong> ${esc(item.methodologyNote)}</p>` : ""}
        </div>

        <div class="learn-more-links">
          <a class="ext-link-btn" href="${esc(item.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">
            <span>Learn More (NASA Archive / Official Page)</span><span>↗</span>
          </a>
          ${
            item.secondaryUrl
              ? `<a class="ext-link-btn secondary" href="${esc(item.secondaryUrl)}" target="_blank" rel="noopener noreferrer">
                  <span>Scientific Reference (Wikipedia / PHL)</span><span>↗</span>
                </a>`
              : ""
          }
        </div>
      `;

      if (star) {
        const orr = $("#insp-orrery");
        if (orr) drawMiniOrrery(orr, star, item.id);
      }
    } else if (item.type === "star") {
      $("#insp-kind-label").textContent = item.isSolarSystem ? "HOME STAR" : "STAR SYSTEM";
      const gal = GALAXY_BY_ID.get(item.galaxyId);
      const plist = PLANETS_BY_STAR.get(item.id) || [];

      body.innerHTML = `
        <div class="insp-hero" id="insp-hero-box"></div>
        <div>
          <h3 class="insp-title">${esc(item.name)}</h3>
          <div class="insp-badges">
            <span class="badge badge-earth">${esc(item.spectralType)}</span>
            <span class="badge badge-galaxy">${esc(gal?.shortName || "Milky Way")}</span>
            ${item.habitableCount > 0 ? `<span class="badge badge-con">${item.habitableCount} Habitable World(s)</span>` : ""}
          </div>
          <p style="margin:8px 0 0;color:#cbd5e1;font-size:12.5px;">${esc(item.summary || "")}</p>
        </div>

        <div class="insp-card">
          <h4>Distance to the Sun</h4>
          <div class="dist-highlight">${item.isSolarSystem ? "0.00 ly (Center of Solar System)" : `${fmtNum(item.distanceLy, 2)} light-years (${fmtNum(item.distancePc, 2)} pc)`}</div>
          <div class="dist-sub">${item.constellation ? `Constellation: ${esc(item.constellation)} &bull; ` : ""}${item.isSolarSystem ? "26,670 ly from Milky Way Center" : esc(voyagerTimeString(item.distanceLy))}</div>
        </div>

        ${buildSunComparisonHtml(item)}

        <div class="insp-card">
          <h4>Known Planets &amp; Habitable Zone (${plist.length})</h4>
          <canvas id="insp-orrery" class="orrery-canvas" width="370" height="106"></canvas>
          <div class="orrery-pills">
            ${
              plist.length
                ? plist.map((pl) => `<button class="orrery-pill" data-jump="${esc(pl.id)}">${esc(pl.name)}</button>`).join("")
                : `<span style="font-size:12px;color:#94a3b8;">No confirmed planets detected yet around this star.</span>`
            }
          </div>
        </div>

        <div class="insp-card">
          <h4>Stellar Parameters</h4>
          <div class="specs-grid">
            <div class="spec-cell"><div class="spec-k">Conservative HZ</div><div class="spec-v">${item.hzConMinAu ? `${item.hzConMinAu}–${item.hzConMaxAu} AU` : "—"}</div></div>
            <div class="spec-cell"><div class="spec-k">Optimistic HZ</div><div class="spec-v">${item.hzOptMinAu ? `${item.hzOptMinAu}–${item.hzOptMaxAu} AU` : "—"}</div></div>
            <div class="spec-cell"><div class="spec-k">Estimated Age</div><div class="spec-v">${item.ageGyr ? `${item.ageGyr} Gyr` : "—"}</div></div>
            <div class="spec-cell"><div class="spec-k">Galactic (l, b)</div><div class="spec-v">${item.glon != null ? `${item.glon.toFixed(1)}°, ${item.glat.toFixed(1)}°` : "—"}</div></div>
          </div>
        </div>

        <div class="learn-more-links">
          <a class="ext-link-btn" href="${esc(item.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">
            <span>Learn More (NASA / SIMBAD)</span><span>↗</span>
          </a>
          ${
            item.secondaryUrl
              ? `<a class="ext-link-btn secondary" href="${esc(item.secondaryUrl)}" target="_blank" rel="noopener noreferrer">
                  <span>Reference Page</span><span>↗</span>
                </a>`
              : ""
          }
        </div>
      `;

      const orr = $("#insp-orrery");
      if (orr) drawMiniOrrery(orr, item, null);
    } else if (item.type === "galaxy") {
      $("#insp-kind-label").textContent = "GALAXY";
      const mw = GALAXY_BY_ID.get("gal_milky_way");
      const sizeRatio = mw && item.diameterLy ? (item.diameterLy / mw.diameterLy).toFixed(2) : "—";
      const starRatio = mw && item.starsNumeric ? (item.starsNumeric / mw.starsNumeric).toFixed(2) : "—";

      body.innerHTML = `
        <div class="insp-hero" id="insp-hero-box"></div>
        <div>
          <h3 class="insp-title">${esc(item.name)}</h3>
          <div class="insp-badges">
            <span class="badge badge-galaxy">${esc(item.galaxyType)}</span>
          </div>
          <p style="margin:8px 0 0;color:#cbd5e1;font-size:12.5px;">${esc(item.description)}</p>
        </div>

        <div class="insp-card">
          <h4>Distance &amp; Exoplanet Context</h4>
          <div class="dist-highlight">${esc(item.distanceLabel)}</div>
          <div class="dist-sub" style="margin-top:6px;">${esc(item.exoplanetContext)}</div>
        </div>

        <div class="insp-card">
          <h4>How It Compares to the Milky Way</h4>
          <div class="specs-grid">
            <div class="spec-cell"><div class="spec-k">Diameter</div><div class="spec-v">${item.diameterLy.toLocaleString()} ly (${sizeRatio}× MW)</div></div>
            <div class="spec-cell"><div class="spec-k">Estimated Stars</div><div class="spec-v">${esc(item.estimatedStars)} (${starRatio}× MW)</div></div>
            <div class="spec-cell"><div class="spec-k">Galactic Longitude</div><div class="spec-v">${item.glon.toFixed(2)}°</div></div>
            <div class="spec-cell"><div class="spec-k">Galactic Latitude</div><div class="spec-v">${item.glat.toFixed(2)}°</div></div>
          </div>
        </div>

        <div class="learn-more-links">
          <a class="ext-link-btn" href="${esc(item.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">
            <span>Learn More (NASA Science)</span><span>↗</span>
          </a>
          <a class="ext-link-btn secondary" href="${esc(item.secondaryUrl)}" target="_blank" rel="noopener noreferrer">
            <span>Reference Page</span><span>↗</span>
          </a>
        </div>
      `;
    }

    // Always draw procedural Canvas base first so visual is never blank while loading or on network hiccup
    const heroBox = $("#insp-hero-box");
    heroBox.innerHTML = `
      <canvas width="390" height="190"></canvas>
      <div class="insp-img-caption">${item.imageUrl ? esc(item.imageCredit || "NASA / ESA / Wikimedia") : "Scientific Procedural Visualization (No direct telescope photograph exists)"}</div>
    `;
    drawProceduralBody(heroBox.querySelector("canvas"), item);
    const capEl = heroBox.querySelector(".insp-img-caption");

    if (item.imageUrl) {
      const img = document.createElement("img");
      img.alt = item.name;
      img.referrerPolicy = "no-referrer";
      img.onload = () => {
        if (img.naturalWidth > 0) img.style.opacity = "1";
      };
      img.onerror = () => {
        img.remove();
        capEl.textContent = "Scientific Procedural Visualization (Photo temporarily unavailable)";
      };
      img.src = item.imageUrl;
      heroBox.insertBefore(img, capEl);
    }

    // Bind mini-orrery jump pills
    body.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => selectObject(btn.dataset.jump));
    });
  }

  // ---------- Catalog Table ----------
  function renderCatalogTable() {
    if (state.view !== "catalog") return;
    const thead = $("#catalog-thead");
    const tbody = $("#catalog-tbody");
    const tab = state.catalogTab;
    const { key, dir } = state.catalogSort;

    let rows = [];
    let cols = [];

    if (tab === "habitable" || tab === "solar") {
      rows = DATA.planets.filter((p) =>
        tab === "habitable"
          ? p.habitability === "conservative" || p.habitability === "optimistic" || p.habitability === "earth" || p.habitability === "ocean_moon" || p.habitability === "extragalactic_candidate"
          : p.discoveryBucket === "solar_system"
      );
      cols = [
        { k: "name", label: "World" },
        { k: "starName", label: "Host Star" },
        { k: "habitability", label: "Tier" },
        { k: "distanceLy", label: "Dist" },
        { k: "esi", label: "ESI" },
        { k: "radiusRe", label: "R⊕" },
        { k: "massMe", label: "M⊕" },
        { k: "tempSurfK", label: "Temp" },
        { k: "discoveryYear", label: "Yr" },
      ];
    } else if (tab === "nearby_stars" || tab === "all_stars") {
      rows = DATA.stars.filter((s) => (tab === "nearby_stars" ? s.distanceLy <= 20 : true));
      cols = [
        { k: "name", label: "Star / System" },
        { k: "spectralType", label: "Type" },
        { k: "distanceLy", label: "Dist" },
        { k: "teffK", label: "Teff" },
        { k: "massSolar", label: "M☉" },
        { k: "luminositySolar", label: "L☉" },
        { k: "planetCount", label: "Planets" },
        { k: "habitableCount", label: "HZ" },
      ];
    } else {
      rows = DATA.galaxies.slice();
      cols = [
        { k: "name", label: "Galaxy" },
        { k: "galaxyType", label: "Type" },
        { k: "distanceLy", label: "Dist" },
        { k: "diameterLy", label: "Diameter" },
        { k: "estimatedStars", label: "Stars" },
        { k: "exoplanetContext", label: "Exoplanets" },
      ];
    }

    const activeFilter = hasAnyActiveFilter();
    if (activeFilter && state.filterMode === "isolate") {
      rows = rows.filter(itemMatchesFilter);
    }

    rows.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") return dir === "asc" ? av - bv : bv - av;
      return dir === "asc" ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
    });

    $("#catalog-count-label").textContent = `${rows.length} rows`;

    thead.innerHTML = `<tr>${cols
      .map((c) => `<th data-sort="${c.k}">${esc(c.label)}${key === c.k ? (dir === "asc" ? " ▲" : " ▼") : ""}</th>`)
      .join("")}<th>Action</th></tr>`;

    tbody.innerHTML = rows
      .map((r) => {
        const dim = activeFilter && state.filterMode === "highlight" && !itemMatchesFilter(r) ? "dim-row" : "";
        const cells = cols
          .map((c) => {
            const v = r[c.k];
            if (c.k === "habitability") {
              const hm = HAB_META[v] || HAB_META.none;
              return `<td><span class="badge ${hm.badgeClass}">${esc(hm.label)}</span></td>`;
            }
            if (c.k === "distanceLy") return `<td class="num">${fmtDistanceLy(v)}</td>`;
            if (c.k === "tempSurfK") return `<td class="num">${fmtTemp(v)}</td>`;
            if (c.k === "esi") return `<td class="num">${v != null ? v.toFixed(3) : "—"}</td>`;
            if (["radiusRe", "massMe", "massSolar", "luminositySolar"].includes(c.k)) {
              return `<td class="num">${v != null ? (v < 0.01 && v > 0 ? v.toExponential(2) : fmtNum(v, 2)) : "—"}</td>`;
            }
            if (c.k === "teffK" || c.k === "diameterLy") return `<td class="num">${v != null ? Math.round(v).toLocaleString() : "—"}</td>`;
            if (c.k === "exoplanetContext") return `<td style="white-space:normal;min-width:170px;max-width:250px;">${esc(v)}</td>`;
            if (c.k === "name" || c.k === "starName" || c.k === "galaxyType") return `<td style="white-space:normal;max-width:165px;">${esc(v ?? "—")}</td>`;
            return `<td>${esc(v ?? "—")}</td>`;
          })
          .join("");
        return `<tr class="${dim}" data-id="${esc(r.id)}">${cells}<td><button class="tbl-locate-btn" data-locate="${esc(r.id)}">Locate</button></td></tr>`;
      })
      .join("");

    thead.querySelectorAll("th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.sort;
        if (state.catalogSort.key === k) state.catalogSort.dir = state.catalogSort.dir === "asc" ? "desc" : "asc";
        else state.catalogSort = { key: k, dir: "asc" };
        renderCatalogTable();
      });
    });

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        const locBtn = e.target.closest("[data-locate]");
        if (locBtn) {
          e.stopPropagation();
          selectObject(locBtn.dataset.locate, true);
        } else {
          selectObject(tr.dataset.id, false);
        }
      });
    });
  }

  // ---------- Educational Methodology Modal (Human-Readable + Resource Links) ----------
  function renderModalTab(tab) {
    $$(".modal-tab").forEach((b) => b.classList.toggle("active", b.dataset.mtab === tab));
    const el = $("#modal-body-content");
    el.scrollTop = 0;
    if (tab === "human") {
      el.innerHTML = `
        <p class="edu-lead">
          When scientists say a planet is "potentially habitable," they usually mean a rocky world where liquid water
          could pool on the surface. Supporting <strong>human life</strong> without spacesuits is an even stricter bar:
          our bodies evolved for Earth's exact gravity, air pressure, temperature range, and magnetic protection.
        </p>

        <div class="edu-section">
          <h3>Why Each Planetary Requirement Matters</h3>
          <div class="edu-grid">
            <div class="edu-card">
              <h4>1. Liquid Water &amp; Comfortable Temperatures</h4>
              <p>Water stays liquid between 0 °C and 100 °C at Earth sea-level pressure. On a planetary scale, a global average temperature between roughly <strong>−10 °C and +45 °C</strong> (Earth averages +15 °C) keeps oceans from boiling into steam or freezing solid. Without Earth's natural greenhouse effect (+33 °C), Earth itself would sit at a frozen −18 °C.</p>
            </div>
            <div class="edu-card">
              <h4>2. Breathable Air &amp; Atmospheric Pressure</h4>
              <p>Humans need oxygen at a partial pressure around <strong>0.16–0.50 bar</strong>—too thin and we suffocate (even if the air is 100% O₂), too dense and oxygen becomes toxic. We also need an inert buffer gas like nitrogen (78% on Earth) to keep total pressure above 0.5 bar so blood and lung fluids do not boil, while keeping carbon dioxide below ~0.5–1%.</p>
            </div>
            <div class="edu-card">
              <h4>3. Surface Gravity (0.5 g to 1.5 g)</h4>
              <p>Gravity shapes both our bodies and the planet itself. Below ~0.3 g (like Mars at 0.38 g), a world struggles to hold onto a thick atmosphere or sustain geological heat. Above ~1.5–2.0 g, walking, pumping blood to the brain, and building muscle become exhausting—and heavier planets tend to trap crushing hydrogen/helium envelopes.</p>
            </div>
            <div class="edu-card">
              <h4>4. Magnetic Shield &amp; Quiet Host Star</h4>
              <p>A molten metallic core generates a magnetic field that deflects solar wind and cosmic radiation, while an ozone layer blocks DNA-damaging UV light. Our Sun is a calm G-type star; orange K-type stars are even steadier and live 20–70 billion years. Red M-dwarfs (which host most nearby habitable planets) erupt with violent flares when young.</p>
            </div>
          </div>
        </div>

        <div class="edu-section">
          <h3>Earth Baseline vs. Human Survival Window</h3>
          <table class="edu-table">
            <thead><tr><th>Specification</th><th>Earth Baseline</th><th>Human Survival / Comfort Range</th><th>What Happens Outside This Range</th></tr></thead>
            <tbody>
              <tr><td>Mean Surface Temp</td><td class="num">+15 °C (288 K)</td><td>−10 °C to +45 °C (planetary avg)</td><td>Too cold: global "snowball" glaciation. Too hot: runaway steam greenhouse (like Venus at +464 °C).</td></tr>
              <tr><td>Stellar Sunlight (S<sub>⊕</sub>)</td><td class="num">1.00 S<sub>⊕</sub></td><td>0.32 – 1.78 S<sub>⊕</sub> (Kopparapu HZ)</td><td>Receives too much heat to keep oceans (inner edge) or too little even with dense CO₂ clouds (outer edge).</td></tr>
              <tr><td>Planet Radius</td><td class="num">1.00 R<sub>⊕</sub></td><td>0.5 – 1.6 R<sub>⊕</sub> (likely rocky)</td><td>Above ~1.6 R<sub>⊕</sub> (<a href="https://arxiv.org/abs/1410.1552" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">Rogers 2015</a>), worlds usually become mini-Neptunes with thick H₂/He gas layers.</td></tr>
              <tr><td>Surface Gravity</td><td class="num">1.00 g (9.81 m/s²)</td><td>~0.5 – 1.5 g</td><td>Below 0.4 g: atmosphere escapes &amp; human bone loss. Above 2 g: extreme cardiovascular strain.</td></tr>
              <tr><td>Air Pressure &amp; Mix</td><td class="num">1.01 bar (78% N₂, 21% O₂)</td><td>0.5 – 3.0 bar total; 0.16–0.5 bar O₂</td><td>Requires pressurized habitats (Mars is 0.006 bar CO₂; Venus is 92 bar crushing CO₂).</td></tr>
              <tr><td>Day-Night Cycle</td><td class="num">24 hours</td><td>Non-locked or thick-atmosphere locked</td><td>Tidally locked worlds keep one side in eternal day and the other in deep freeze unless winds redistribute heat.</td></tr>
            </tbody>
          </table>
        </div>

        <div class="edu-callout">
          <strong>Key Takeaway:</strong> NASA has found <strong>${DATA.meta.counts.totalPotentiallyHabitable}</strong> potentially habitable exoplanets in the right temperature and size range—but we have <em>not yet confirmed breathable oxygen or liquid water</em> on any of them. Detecting those atmospheric gases is the next frontier for JWST and NASA's upcoming Habitable Worlds Observatory.
        </div>
      `;
    } else if (tab === "method") {
      el.innerHTML = `
        <p class="edu-lead">
          Astronomers cannot yet take direct surface photographs of rocky exoplanets—they are billions of times dimmer than their host stars. Instead, scientists combine four interlocking methods to infer whether a distant world could hold liquid water.
        </p>

        <div class="edu-section">
          <h3>The 4-Step Scientific Pipeline</h3>
          <div class="edu-grid">
            <div class="edu-card">
              <h4>Step 1: Measure Size &amp; Mass Indirectly</h4>
              <p><strong>Transit Photometry</strong> (Kepler, TESS) watches for tiny, clockwork dips in starlight when a planet crosses in front of its star—measuring the planet's <em>radius</em> and orbit. <strong>Radial Velocity</strong> (HARPS, ESPRESSO) measures the tiny gravitational tug on the star—revealing the planet's minimum <em>mass</em>.</p>
            </div>
            <div class="edu-card">
              <h4>Step 2: Climate Modeling (Kopparapu 2014)</h4>
              <p>Using 1D radiative-convective atmosphere models, <a href="https://iopscience.iop.org/article/10.1088/2041-8205/787/2/L29" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">Kopparapu et al. (2014)</a> computed the exact stellar energy flux (<em>S<sub>eff</sub></em>) where a rocky planet avoids boiling its oceans (inner edge) or freezing solid under maximum CO₂ warming (outer edge). Cool red stars emit more infrared light, which water and CO₂ absorb efficiently, shifting their HZ slightly outward in flux.</p>
            </div>
            <div class="edu-card">
              <h4>Step 3: Conservative vs. Optimistic Tiers</h4>
              <p>The <a href="https://phl.upr.edu/hwc" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">PHL Habitable Worlds Catalog</a> separates worlds into two tiers:<br>
              <strong>Conservative (emerald):</strong> Sits strictly inside Runaway Greenhouse → Maximum Greenhouse flux AND has rocky dimensions (0.5–1.6 R<sub>⊕</sub> or 0.1–3 M<sub>⊕</sub>).<br>
              <strong>Optimistic (cyan):</strong> Extends to Recent Venus → Early Mars empirical limits and allows larger Super-Earths up to 2.5 R<sub>⊕</sub> (≤ 10 M<sub>⊕</sub>).</p>
            </div>
            <div class="edu-card">
              <h4>Step 4: Earth Similarity Index (ESI) &amp; JWST</h4>
              <p>Introduced by <a href="https://www.liebertpub.com/doi/10.1089/ast.2010.0592" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">Schulze-Makuch et al. (2011)</a>, <strong>ESI</strong> scores radius and stellar flux from 0.00 to 1.00 (Earth = 1.00) to rank Earth-likeness—note that high ESI alone does not prove an atmosphere exists! Today, the <a href="https://science.nasa.gov/mission/webb/" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">James Webb Space Telescope (JWST)</a> inspects transiting worlds like K2-18 b and TRAPPIST-1 for H₂O, CO₂, CH₄, and cloud signatures.</p>
            </div>
          </div>
        </div>

        <div class="formula-box">
          Kopparapu et al. (2014): S_eff(T*) = S₀ + a·T* + b·T*² + c·T*³ + d·T*⁴ &nbsp;|&nbsp; T* = T_eff − 5780 K &nbsp;|&nbsp; Distance (AU) = √(L_star / S_eff)
        </div>

        <div class="edu-section">
          <h3>Relevant Scientific Resources</h3>
          <ul class="edu-resource-list">
            <li><a href="https://exoplanetarchive.ipac.caltech.edu/" target="_blank" rel="noopener noreferrer">NASA Exoplanet Archive (Caltech / IPAC)</a> — Live authoritative database of all ${DATA.meta.nasaTotalConfirmedExoplanets.toLocaleString()} confirmed exoplanets.</li>
            <li><a href="https://phl.upr.edu/hwc" target="_blank" rel="noopener noreferrer">PHL Habitable Worlds Catalog (University of Puerto Rico at Arecibo)</a> — Official Conservative &amp; Optimistic potentially habitable worlds catalog.</li>
            <li><a href="https://science.nasa.gov/exoplanets/habitable-zone/" target="_blank" rel="noopener noreferrer">NASA Science: What Is the Habitable Zone?</a> — Accessible NASA overview of circumstellar habitable zones and biosignatures.</li>
            <li><a href="https://iopscience.iop.org/article/10.1088/2041-8205/787/2/L29" target="_blank" rel="noopener noreferrer">Kopparapu et al. (2014), ApJ Letters 787, L29</a> — Peer-reviewed habitable zone equations used directly by this atlas.</li>
            <li><a href="https://arxiv.org/abs/1410.1552" target="_blank" rel="noopener noreferrer">Rogers (2015), ApJ 801, 41 — Most 1.6 Earth-Radii Planets Are Not Rocky</a> — Key empirical study defining the rocky vs. volatile boundary.</li>
          </ul>
        </div>
      `;
    } else {
      el.innerHTML = `
        <div class="edu-callout" style="background:rgba(167,139,250,0.12);border-color:rgba(167,139,250,0.4);color:#ede9fe;">
          <strong>Is this all the known galaxies?</strong><br>
          <strong>No!</strong> Astronomers estimate there are <strong>200 billion to 2 trillion galaxies</strong> in the observable universe—including <strong>80+ galaxies</strong> in our Local Group alone. This atlas maps <strong>12 iconic, scientifically pivotal galaxies</strong>: our home Milky Way, nearby Local Group neighbors, and distant gravitational-lens galaxies where astronomers have spotted the only known extragalactic planet candidates.
        </div>

        <div class="edu-section">
          <h3>Why Do All Confirmed Exoplanets Orbit Inside the Milky Way?</h3>
          <p>Even the closest major spiral galaxy, Andromeda (M31), is <strong>2.54 million light-years away</strong>—hundreds of times farther than telescopes like Kepler or TESS can isolate individual stars to watch tiny 0.01% transit dips. Consequently, <strong>100% of the ${DATA.meta.nasaTotalConfirmedExoplanets.toLocaleString()} confirmed exoplanets</strong> live inside our Milky Way (mostly within a few thousand light-years of the Sun).</p>
          <p>Outside the Milky Way, astronomers can only glimpse planets through extreme phenomena: <strong>X-ray binary eclipses</strong> (<em>M51-ULS-1b</em> in the Whirlpool Galaxy, 28 million ly away) and <strong>gravitational microlensing</strong> (<em>PA-99-N2 b</em> in Andromeda, <em>Q0957+561 b</em> at 3.7 billion ly, and <em>RX J1131−1231</em>'s unbound rogue planet population at 3.8 billion ly). Click any galaxy halo on the map to focus inside it and inspect those candidates!</p>
        </div>

        <div class="edu-section">
          <h3>Primary Data Sources &amp; Extragalactic Studies</h3>
          <ul class="edu-resource-list">
            ${DATA.meta.sources
              .map((s) => `<li><strong>${esc(s.name)}:</strong> <a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a></li>`)
              .join("")}
            <li><strong>Chandra X-ray Extragalactic Candidate (M51-ULS-1b):</strong> <a href="https://science.nasa.gov/universe/exoplanets/chandra-sees-evidence-for-possible-planet-in-another-galaxy/" target="_blank" rel="noopener noreferrer">NASA Science Press Feature (Di Stefano et al. 2021)</a></li>
            <li><strong>Extragalactic Rogue Planet Population (RX J1131−1231):</strong> <a href="https://chandra.harvard.edu/press/18_releases/press_020218.html" target="_blank" rel="noopener noreferrer">Chandra Press Release (Dai &amp; Guerras 2018, ApJL)</a></li>
            <li><strong>NASA Planetary Fact Sheet (Solar System Orbits &amp; Inclinations):</strong> <a href="https://nssdc.gsfc.nasa.gov/planetary/factsheet/" target="_blank" rel="noopener noreferrer">nssdc.gsfc.nasa.gov/planetary/factsheet/</a></li>
          </ul>
        </div>
      `;
    }
  }

  // ---------- Filters & Search Wiring ----------
  function syncFilterUIFromState() {
    $$(".flt-hab").forEach((cb) => (cb.checked = state.filters.hab.has(cb.value)));
    $$(".flt-pclass").forEach((cb) => (cb.checked = state.filters.pclass.has(cb.value)));
    $$(".flt-gal").forEach((cb) => (cb.checked = state.filters.galaxy.has(cb.value)));
    $$(".spec-chip").forEach((ch) => ch.classList.toggle("active", state.filters.spec.has(ch.dataset.spec)));
    $$(".disc-chip").forEach((ch) => ch.classList.toggle("active", state.filters.disc.has(ch.dataset.disc)));
    $$(".preset-btn").forEach((b) => b.classList.toggle("active", b.dataset.preset === state.activePreset));
  }

  function applyFiltersChanged() {
    const active = hasAnyActiveFilter();
    const pCount = DATA.planets.filter(planetMatchesFilter).length;
    const sCount = DATA.stars.filter(starMatchesFilter).length;
    const gCount = DATA.galaxies.filter(galaxyMatchesFilter).length;
    $("#filter-match-summary").textContent = active
      ? `Highlighted: ${pCount} planets • ${sCount} stars • ${gCount} galaxies`
      : `Showing all ${DATA.planets.length} planets, ${DATA.stars.length} stars, ${DATA.galaxies.length} galaxies`;
    renderCosmicMap();
    render3DView();
    renderHzChart();
    renderCatalogTable();
  }

  function clearFilters() {
    state.activePreset = null;
    state.filters.hab.clear();
    state.filters.pclass.clear();
    state.filters.spec.clear();
    state.filters.galaxy.clear();
    state.filters.disc.clear();
    state.filters.maxDistLy = Infinity;
    state.filters.minEsi = 0;
    $("#slider-dist").value = "100";
    $("#val-dist").textContent = "All Distances";
    $("#slider-esi").value = "0";
    $("#val-esi").textContent = "0.00";
    syncFilterUIFromState();
    applyFiltersChanged();
  }

  function applyPreset(preset) {
    if (state.activePreset === preset) {
      clearFilters();
      return;
    }
    clearFilters();
    state.activePreset = preset;
    if (preset === "all_habitable") {
      state.filters.hab.add("earth");
      state.filters.hab.add("conservative");
      state.filters.hab.add("optimistic");
    } else if (preset === "conservative") {
      state.filters.hab.add("conservative");
    } else if (preset === "gk_habitable") {
      state.filters.hab.add("earth");
      state.filters.hab.add("conservative");
      state.filters.hab.add("optimistic");
      state.filters.spec.add("G");
      state.filters.spec.add("K");
    } else if (preset === "earth_sized") {
      state.filters.pclass.add("terrestrial");
    } else if (preset === "nearby_stars") {
      state.filters.maxDistLy = 20;
      $("#slider-dist").value = "18";
      $("#val-dist").textContent = "≤ 20 ly";
      if (state.view === "map3d") set3DScale("nearby");
      else setScalePreset("nearby");
    } else if (preset === "galaxies") {
      state.filters.hab.add("extragalactic_candidate");
      if (state.view === "map3d") set3DScale("galaxies");
      else setScalePreset("galaxies");
    }
    syncFilterUIFromState();
    applyFiltersChanged();
  }

  function switchView(view) {
    state.view = view;
    $(".workspace")?.setAttribute("data-view", view);
    $$(".view-tab").forEach((t) => {
      const act = t.dataset.view === view;
      t.classList.toggle("active", act);
      t.setAttribute("aria-selected", act ? "true" : "false");
    });
    $$(".view-pane").forEach((p) => p.classList.toggle("active", p.id === `view-${view}`));
    updateFocusBanners();
    if (view === "map") renderCosmicMap();
    else if (view === "map3d") {
      if (!state.focusedStarId && !state.focusedGalaxyId && state.cam3d.scale === "solar") {
        focusStarSystem("star_sun");
      } else {
        update3DScaleReadout();
        render3DView();
      }
    }
    else if (view === "hz") renderHzChart();
    else if (view === "catalog") renderCatalogTable();
  }

  // ---------- Canvas Mouse, Touch & Wheel Interactions ----------
  function setupCanvasEvents() {
    const mapCanvas = $("#cosmic-canvas");
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let lastY = 0;
    let touchPinchDist2d = 0;
    let touchMoved2d = false;
    let touchPinched2d = false;
    let lastTouchEnd2d = 0;

    function handleCanvasHit2d(mx, my, extraRadius = 0) {
      const found = findClosestHit(state.hitTargets, mx, my, extraRadius);
      if (found) {
        if (found.type === "galaxy" && found.id !== "gal_milky_way") {
          selectObject(found.id, true);
        } else if (found.type === "star" && state.focusedStarId !== found.id) {
          selectObject(found.id, true);
        } else {
          selectObject(found.id, false);
        }
      }
    }

    mapCanvas.addEventListener("mousedown", (e) => {
      dragging = true;
      moved = false;
      lastX = e.clientX;
      lastY = e.clientY;
      state.cam.animating = false;
    });

    window.addEventListener("mousemove", (e) => {
      if (dragging && state.view === "map") {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        state.cam.x -= dx / state.cam.zoom;
        state.cam.y -= dy / state.cam.zoom;
        lastX = e.clientX;
        lastY = e.clientY;
        renderCosmicMap();
      }
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });

    mapCanvas.addEventListener("mousemove", (e) => {
      if (dragging) return;
      const rect = mapCanvas.getBoundingClientRect();
      const found = findClosestHit(state.hitTargets, e.clientX - rect.left, e.clientY - rect.top);
      showHoverTooltip(found, e.clientX, e.clientY);
      mapCanvas.style.cursor = found ? "pointer" : "grab";
    });

    mapCanvas.addEventListener("mouseleave", () => showHoverTooltip(null));

    mapCanvas.addEventListener("click", (e) => {
      if (Date.now() - lastTouchEnd2d < 450 || moved) return;
      const rect = mapCanvas.getBoundingClientRect();
      handleCanvasHit2d(e.clientX - rect.left, e.clientY - rect.top);
    });

    mapCanvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 0) return;
        e.preventDefault();
        showHoverTooltip(null);
        state.cam.animating = false;
        if (e.touches.length === 1) {
          dragging = true;
          touchMoved2d = false;
          touchPinched2d = false;
          lastX = e.touches[0].clientX;
          lastY = e.touches[0].clientY;
        } else if (e.touches.length >= 2) {
          dragging = false;
          touchPinched2d = true;
          const [t0, t1] = e.touches;
          touchPinchDist2d = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          lastX = (t0.clientX + t1.clientX) / 2;
          lastY = (t0.clientY + t1.clientY) / 2;
        }
      },
      { passive: false }
    );

    mapCanvas.addEventListener(
      "touchmove",
      (e) => {
        if (state.view !== "map" || e.touches.length === 0) return;
        e.preventDefault();
        if (e.touches.length === 1 && dragging) {
          const tx = e.touches[0].clientX;
          const ty = e.touches[0].clientY;
          const dx = tx - lastX;
          const dy = ty - lastY;
          if (Math.hypot(dx, dy) > 6) touchMoved2d = true;
          state.cam.x -= dx / state.cam.zoom;
          state.cam.y -= dy / state.cam.zoom;
          lastX = tx;
          lastY = ty;
          renderCosmicMap();
        } else if (e.touches.length >= 2) {
          const [t0, t1] = e.touches;
          const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          const cx = (t0.clientX + t1.clientX) / 2;
          const cy = (t0.clientY + t1.clientY) / 2;
          const rect = mapCanvas.getBoundingClientRect();
          const mx = cx - rect.left;
          const my = cy - rect.top;
          if (touchPinchDist2d > 8 && dist > 8) {
            const factor = dist / touchPinchDist2d;
            const before = screenToWorld(mx, my, mapCanvas);
            const nextZoom = Math.max(minCosmicZoom(mapCanvas), Math.min(40, state.cam.zoom * factor));
            if (factor < 1 && maybeAutoExitFocusOnZoomOut(false, nextZoom)) {
              touchPinchDist2d = dist;
              lastX = cx;
              lastY = cy;
              renderCosmicMap();
              return;
            }
            state.cam.zoom = nextZoom;
            const after = screenToWorld(mx, my, mapCanvas);
            state.cam.x += before.wx - after.wx;
            state.cam.y += before.wy - after.wy;
            updateScaleReadout();
          }
          state.cam.x -= (cx - lastX) / state.cam.zoom;
          state.cam.y -= (cy - lastY) / state.cam.zoom;
          touchPinchDist2d = dist;
          lastX = cx;
          lastY = cy;
          renderCosmicMap();
        }
      },
      { passive: false }
    );

    mapCanvas.addEventListener(
      "touchend",
      (e) => {
        lastTouchEnd2d = Date.now();
        if (e.touches.length === 1) {
          dragging = true;
          touchMoved2d = true;
          touchPinchDist2d = 0;
          lastX = e.touches[0].clientX;
          lastY = e.touches[0].clientY;
          return;
        }
        if (dragging && !touchMoved2d && !touchPinched2d && e.changedTouches.length === 1) {
          const rect = mapCanvas.getBoundingClientRect();
          handleCanvasHit2d(e.changedTouches[0].clientX - rect.left, e.changedTouches[0].clientY - rect.top, 12);
        }
        dragging = false;
        touchPinchDist2d = 0;
      },
      { passive: false }
    );
    mapCanvas.addEventListener("touchcancel", () => {
      dragging = false;
      touchPinchDist2d = 0;
    });

    mapCanvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        state.cam.animating = false;
        const rect = mapCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const before = screenToWorld(mx, my, mapCanvas);
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        const nextZoom = Math.max(minCosmicZoom(mapCanvas), Math.min(40, state.cam.zoom * factor));
        if (factor < 1 && maybeAutoExitFocusOnZoomOut(false, nextZoom)) {
          renderCosmicMap();
          return;
        }
        state.cam.zoom = nextZoom;
        const after = screenToWorld(mx, my, mapCanvas);
        state.cam.x += before.wx - after.wx;
        state.cam.y += before.wy - after.wy;
        updateScaleReadout();
        renderCosmicMap();
      },
      { passive: false }
    );

    // 3D Canvas interactions (drag/touch to orbit around pivot, Shift+drag or 2-finger pan, wheel/pinch zooms to cursor, click/tap star/galaxy to focus)
    const c3d = $("#canvas-3d");
    let drag3d = false;
    let moved3d = false;
    let pan3d = false;
    let lx3d = 0;
    let ly3d = 0;
    let pinchDist3d = 0;
    let touchPinched3d = false;
    let lastTouchEnd3d = 0;

    function handleCanvasHit3d(mx, my, extraRadius = 0) {
      const item = findClosestHit(state.hitTargets3d, mx, my, extraRadius);
      if (item) {
        const shouldFocus =
          (item.type === "galaxy" && item.id !== "gal_milky_way") ||
          (item.type === "star" && state.focusedStarId !== item.id);
        selectObject(item.id, shouldFocus);
      }
    }

    c3d.addEventListener("contextmenu", (e) => e.preventDefault());
    c3d.addEventListener("mousedown", (e) => {
      drag3d = true;
      moved3d = false;
      pan3d = e.shiftKey || e.button === 2;
      lx3d = e.clientX;
      ly3d = e.clientY;
      state.cam3d.animating = false;
    });
    window.addEventListener("mousemove", (e) => {
      if (drag3d && state.view === "map3d") {
        const dx = e.clientX - lx3d;
        const dy = e.clientY - ly3d;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved3d = true;
        if (pan3d || e.shiftKey) {
          const dpr = window.devicePixelRatio || 1;
          const w = c3d.width / dpr;
          const h = c3d.height / dpr;
          const p0 = unproject3DPlane(w / 2, h / 2, c3d);
          const p1 = unproject3DPlane(w / 2 + dx, h / 2 + dy, c3d);
          state.cam3d.tx += p0.wx - p1.wx;
          state.cam3d.ty += p0.wy - p1.wy;
          state.cam3d.targetTx = state.cam3d.tx;
          state.cam3d.targetTy = state.cam3d.ty;
        } else {
          state.cam3d.yaw -= dx * 0.008;
          state.cam3d.pitch = Math.max(0.03, Math.min(1.56, state.cam3d.pitch + dy * 0.007));
          state.cam3d.targetYaw = state.cam3d.yaw;
          state.cam3d.targetPitch = state.cam3d.pitch;
        }
        lx3d = e.clientX;
        ly3d = e.clientY;
        render3DView();
      }
    });
    window.addEventListener("mouseup", () => {
      drag3d = false;
      pan3d = false;
    });
    c3d.addEventListener("mousemove", (e) => {
      if (drag3d) return;
      const rect = c3d.getBoundingClientRect();
      const found = findClosestHit(state.hitTargets3d, e.clientX - rect.left, e.clientY - rect.top);
      showHoverTooltip(found, e.clientX, e.clientY);
      c3d.style.cursor = found ? "pointer" : "grab";
    });
    c3d.addEventListener("mouseleave", () => showHoverTooltip(null));
    c3d.addEventListener("click", (e) => {
      if (Date.now() - lastTouchEnd3d < 450 || moved3d) return;
      const rect = c3d.getBoundingClientRect();
      handleCanvasHit3d(e.clientX - rect.left, e.clientY - rect.top);
    });
    c3d.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 0) return;
        e.preventDefault();
        showHoverTooltip(null);
        state.cam3d.animating = false;
        if (e.touches.length === 1) {
          drag3d = true;
          moved3d = false;
          touchPinched3d = false;
          lx3d = e.touches[0].clientX;
          ly3d = e.touches[0].clientY;
        } else if (e.touches.length >= 2) {
          drag3d = false;
          touchPinched3d = true;
          const [t0, t1] = e.touches;
          pinchDist3d = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          lx3d = (t0.clientX + t1.clientX) / 2;
          ly3d = (t0.clientY + t1.clientY) / 2;
        }
      },
      { passive: false }
    );
    c3d.addEventListener(
      "touchmove",
      (e) => {
        if (state.view !== "map3d" || e.touches.length === 0) return;
        e.preventDefault();
        if (e.touches.length === 1 && drag3d) {
          const tx = e.touches[0].clientX;
          const ty = e.touches[0].clientY;
          const dx = tx - lx3d;
          const dy = ty - ly3d;
          if (Math.hypot(dx, dy) > 6) moved3d = true;
          state.cam3d.yaw -= dx * 0.008;
          state.cam3d.pitch = Math.max(0.03, Math.min(1.56, state.cam3d.pitch + dy * 0.007));
          state.cam3d.targetYaw = state.cam3d.yaw;
          state.cam3d.targetPitch = state.cam3d.pitch;
          lx3d = tx;
          ly3d = ty;
          render3DView();
        } else if (e.touches.length >= 2) {
          const [t0, t1] = e.touches;
          const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          const cx = (t0.clientX + t1.clientX) / 2;
          const cy = (t0.clientY + t1.clientY) / 2;
          const rect = c3d.getBoundingClientRect();
          const mx = cx - rect.left;
          const my = cy - rect.top;
          if (pinchDist3d > 8 && dist > 8) {
            const before = unproject3DPlane(mx, my, c3d);
            const factor = dist / pinchDist3d;
            const nextZoom = Math.max(minCosmicZoom(c3d), Math.min(40, state.cam3d.zoom * factor));
            if (factor < 1 && maybeAutoExitFocusOnZoomOut(true, nextZoom)) {
              pinchDist3d = dist;
              lx3d = cx;
              ly3d = cy;
              render3DView();
              return;
            }
            state.cam3d.zoom = nextZoom;
            state.cam3d.targetZoom = state.cam3d.zoom;
            const after = unproject3DPlane(mx, my, c3d);
            state.cam3d.tx += before.wx - after.wx;
            state.cam3d.ty += before.wy - after.wy;
          }
          const dx = cx - lx3d;
          const dy = cy - ly3d;
          if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
            const dpr = window.devicePixelRatio || 1;
            const w = c3d.width / dpr;
            const h = c3d.height / dpr;
            const p0 = unproject3DPlane(w / 2, h / 2, c3d);
            const p1 = unproject3DPlane(w / 2 + dx, h / 2 + dy, c3d);
            state.cam3d.tx += p0.wx - p1.wx;
            state.cam3d.ty += p0.wy - p1.wy;
          }
          state.cam3d.targetTx = state.cam3d.tx;
          state.cam3d.targetTy = state.cam3d.ty;
          update3DScaleReadout();
          pinchDist3d = dist;
          lx3d = cx;
          ly3d = cy;
          render3DView();
        }
      },
      { passive: false }
    );
    c3d.addEventListener(
      "touchend",
      (e) => {
        lastTouchEnd3d = Date.now();
        if (e.touches.length === 1) {
          drag3d = true;
          moved3d = true;
          pinchDist3d = 0;
          lx3d = e.touches[0].clientX;
          ly3d = e.touches[0].clientY;
          return;
        }
        if (drag3d && !moved3d && !touchPinched3d && e.changedTouches.length === 1) {
          const rect = c3d.getBoundingClientRect();
          handleCanvasHit3d(e.changedTouches[0].clientX - rect.left, e.changedTouches[0].clientY - rect.top, 12);
        }
        drag3d = false;
        touchPinched3d = false;
        pinchDist3d = 0;
      },
      { passive: false }
    );
    c3d.addEventListener("touchcancel", () => {
      drag3d = false;
      pinchDist3d = 0;
    });
    c3d.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        state.cam3d.animating = false;
        const rect = c3d.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const before = unproject3DPlane(mx, my, c3d);
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        const nextZoom = Math.max(minCosmicZoom(c3d), Math.min(40, state.cam3d.zoom * factor));
        if (factor < 1 && maybeAutoExitFocusOnZoomOut(true, nextZoom)) {
          render3DView();
          return;
        }
        state.cam3d.zoom = nextZoom;
        state.cam3d.targetZoom = state.cam3d.zoom;
        const after = unproject3DPlane(mx, my, c3d);
        state.cam3d.tx += before.wx - after.wx;
        state.cam3d.ty += before.wy - after.wy;
        state.cam3d.targetTx = state.cam3d.tx;
        state.cam3d.targetTy = state.cam3d.ty;
        update3DScaleReadout();
        render3DView();
      },
      { passive: false }
    );

    // HZ Canvas interactions (mouse & touch)
    const hzCanvas = $("#hz-canvas");
    let hzTouchDrag = false;
    let hzTouchMoved = false;
    let hzPinched = false;
    let hzPinchDist = 0;
    let hzLastX = 0;
    let hzLastY = 0;
    let lastTouchEndHz = 0;

    hzCanvas.addEventListener("mousemove", (e) => {
      const rect = hzCanvas.getBoundingClientRect();
      const found = findClosestHit(state.hzHitTargets, e.clientX - rect.left, e.clientY - rect.top);
      showHoverTooltip(found, e.clientX, e.clientY);
      hzCanvas.style.cursor = found ? "pointer" : "crosshair";
    });
    hzCanvas.addEventListener("mouseleave", () => showHoverTooltip(null));
    hzCanvas.addEventListener("click", (e) => {
      if (Date.now() - lastTouchEndHz < 450) return;
      const rect = hzCanvas.getBoundingClientRect();
      const found = findClosestHit(state.hzHitTargets, e.clientX - rect.left, e.clientY - rect.top);
      if (found) selectObject(found.id);
    });
    hzCanvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 0) return;
        e.preventDefault();
        showHoverTooltip(null);
        if (e.touches.length === 1) {
          hzTouchDrag = true;
          hzTouchMoved = false;
          hzPinched = false;
          hzLastX = e.touches[0].clientX;
          hzLastY = e.touches[0].clientY;
        } else if (e.touches.length >= 2) {
          hzTouchDrag = false;
          hzPinched = true;
          const [t0, t1] = e.touches;
          hzPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          hzLastX = (t0.clientX + t1.clientX) / 2;
          hzLastY = (t0.clientY + t1.clientY) / 2;
        }
      },
      { passive: false }
    );
    hzCanvas.addEventListener(
      "touchmove",
      (e) => {
        if (state.view !== "hz" || e.touches.length === 0) return;
        e.preventDefault();
        const pw = Math.max(180, hzCanvas.clientWidth - 150);
        const ph = Math.max(180, hzCanvas.clientHeight - 100);
        if (e.touches.length === 1 && hzTouchDrag) {
          const tx = e.touches[0].clientX;
          const ty = e.touches[0].clientY;
          const dx = tx - hzLastX;
          const dy = ty - hzLastY;
          if (Math.hypot(dx, dy) > 6) hzTouchMoved = true;
          const logMin = Math.log10(state.hzCam.xMin);
          const logMax = Math.log10(state.hzCam.xMax);
          const dLog = (dx / pw) * (logMax - logMin);
          const nextLogMin = Math.max(Math.log10(0.04), Math.min(Math.log10(4), logMin + dLog));
          const nextLogMax = nextLogMin + (logMax - logMin);
          state.hzCam.xMin = Math.pow(10, nextLogMin);
          state.hzCam.xMax = Math.pow(10, nextLogMax);
          const ySpan = state.hzCam.yMax - state.hzCam.yMin;
          const dTeff = (dy / ph) * ySpan;
          state.hzCam.yMin = Math.max(1800, Math.min(6000, state.hzCam.yMin + dTeff));
          state.hzCam.yMax = state.hzCam.yMin + ySpan;
          hzLastX = tx;
          hzLastY = ty;
          renderHzChart();
        } else if (e.touches.length >= 2) {
          const [t0, t1] = e.touches;
          const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          if (hzPinchDist > 8 && dist > 8) {
            const f = hzPinchDist / dist;
            const xc = (state.hzCam.xMin + state.hzCam.xMax) / 2;
            const yc = (state.hzCam.yMin + state.hzCam.yMax) / 2;
            const xr = Math.min(6, Math.max(0.4, (state.hzCam.xMax - state.hzCam.xMin) * f));
            const yr = Math.min(5500, Math.max(800, (state.hzCam.yMax - state.hzCam.yMin) * f));
            state.hzCam.xMin = Math.max(0.05, xc - xr / 2);
            state.hzCam.xMax = xc + xr / 2;
            state.hzCam.yMin = Math.max(2000, yc - yr / 2);
            state.hzCam.yMax = Math.min(7800, yc + yr / 2);
            hzPinchDist = dist;
            renderHzChart();
          }
        }
      },
      { passive: false }
    );
    hzCanvas.addEventListener(
      "touchend",
      (e) => {
        lastTouchEndHz = Date.now();
        if (e.touches.length === 1) {
          hzTouchDrag = true;
          hzTouchMoved = true;
          hzPinchDist = 0;
          hzLastX = e.touches[0].clientX;
          hzLastY = e.touches[0].clientY;
          return;
        }
        if (hzTouchDrag && !hzTouchMoved && !hzPinched && e.changedTouches.length === 1) {
          const rect = hzCanvas.getBoundingClientRect();
          const found = findClosestHit(
            state.hzHitTargets,
            e.changedTouches[0].clientX - rect.left,
            e.changedTouches[0].clientY - rect.top,
            12
          );
          if (found) selectObject(found.id);
        }
        hzTouchDrag = false;
        hzPinched = false;
        hzPinchDist = 0;
      },
      { passive: false }
    );
    hzCanvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const f = e.deltaY < 0 ? 0.88 : 1.14;
        const xc = (state.hzCam.xMin + state.hzCam.xMax) / 2;
        const yc = (state.hzCam.yMin + state.hzCam.yMax) / 2;
        const xr = Math.min(6, Math.max(0.4, (state.hzCam.xMax - state.hzCam.xMin) * f));
        const yr = Math.min(5500, Math.max(800, (state.hzCam.yMax - state.hzCam.yMin) * f));
        state.hzCam.xMin = Math.max(0.05, xc - xr / 2);
        state.hzCam.xMax = xc + xr / 2;
        state.hzCam.yMin = Math.max(2000, yc - yr / 2);
        state.hzCam.yMax = Math.min(7800, yc + yr / 2);
        renderHzChart();
      },
      { passive: false }
    );
  }

  function showHoverTooltip(item, cx, cy) {
    const tip = $("#hover-tooltip");
    if (!item) {
      tip.classList.add("hidden");
      return;
    }
    let sub = "";
    let meta = "";
    if (item.type === "planet") {
      sub = HAB_META[item.habitability]?.label || "Planet";
      meta = `${fmtDistanceLy(item.distanceLy)} • ${item.esi != null ? "ESI " + item.esi.toFixed(2) : PCLASS_LABELS[item.planetClass] || ""}`;
    } else if (item.type === "star") {
      sub = `Star (${item.spectralType})`;
      meta = `${fmtDistanceLy(item.distanceLy)} • ${item.planetCount} planet(s)`;
    } else {
      sub = item.galaxyType;
      meta = item.distanceLabel;
    }
    tip.innerHTML = `<div class="ht-title">${esc(item.name)}</div><div class="ht-sub">${esc(sub)}</div><div class="ht-meta">${esc(meta)}</div>`;
    tip.style.left = `${Math.min(window.innerWidth - 270, cx + 14)}px`;
    tip.style.top = `${Math.min(window.innerHeight - 90, cy + 14)}px`;
    tip.classList.remove("hidden");
  }

  // ---------- Initialization ----------
  async function init() {
    if (window.COSMOS_DATA) {
      DATA = window.COSMOS_DATA;
    } else {
      const resp = await fetch("data/cosmos_data.json");
      DATA = await resp.json();
    }

    for (const g of DATA.galaxies) {
      BY_ID.set(g.id, g);
      GALAXY_BY_ID.set(g.id, g);
    }
    for (const s of DATA.stars) {
      BY_ID.set(s.id, s);
      STAR_BY_ID.set(s.id, s);
      PLANETS_BY_STAR.set(s.id, []);
    }
    for (const p of DATA.planets) {
      BY_ID.set(p.id, p);
      if (!PLANETS_BY_STAR.has(p.starId)) PLANETS_BY_STAR.set(p.starId, []);
      PLANETS_BY_STAR.get(p.starId).push(p);
    }

    // Populate Header Stats & About Summary + Habitability Counts
    const c = DATA.meta.counts;
    const statsSummaryText =
      `${DATA.meta.nasaTotalConfirmedExoplanets.toLocaleString()} NASA Confirmed Exoplanets • ` +
      `${c.totalPotentiallyHabitable} Potentially Habitable (${c.conservativeHz} Conservative / ${c.optimisticHz} Optimistic) • ` +
      `${c.stars} Stars • ${c.galaxies} Galaxies`;
    const badgeEl = $("#dataset-stats-badge");
    if (badgeEl) badgeEl.textContent = statsSummaryText;
    const aboutStatsEl = $("#about-stats-summary");
    if (aboutStatsEl) aboutStatsEl.textContent = statsSummaryText;

    $("#cnt-hab-earth").textContent = DATA.planets.filter((p) => p.habitability === "earth").length;
    $("#cnt-hab-con").textContent = c.conservativeHz;
    $("#cnt-hab-opt").textContent = c.optimisticHz;
    $("#cnt-hab-moon").textContent = c.oceanMoons;
    $("#cnt-hab-extra").textContent = DATA.planets.filter((p) => p.habitability === "extragalactic_candidate").length;
    $("#cnt-hab-none").textContent = DATA.planets.filter((p) => p.habitability === "none").length;

    // Populate Galaxy Checkboxes
    const galList = $("#galaxy-filter-list");
    galList.innerHTML = DATA.galaxies
      .map(
        (g) => `
        <label class="chk-row">
          <input type="checkbox" class="flt-gal" value="${esc(g.id)}" />
          <span>${esc(g.shortName)}</span>
        </label>`
      )
      .join("");

    // Event listeners
    $$(".view-tab").forEach((t) => t.addEventListener("click", () => switchView(t.dataset.view)));
    $$(".scale-btn").forEach((b) => b.addEventListener("click", () => setScalePreset(b.dataset.scale)));
    $$(".cat-tab").forEach((b) =>
      b.addEventListener("click", () => {
        $$(".cat-tab").forEach((x) => x.classList.toggle("active", x === b));
        state.catalogTab = b.dataset.cat;
        renderCatalogTable();
      })
    );

    $("#btn-zoom-in").addEventListener("click", () => animateCamera(state.cam.x, state.cam.y, state.cam.zoom * 1.45));
    $("#btn-zoom-out").addEventListener("click", () => {
      const nextZoom = Math.max(minCosmicZoom($("#cosmic-canvas")), state.cam.zoom / 1.45);
      if (maybeAutoExitFocusOnZoomOut(false, nextZoom)) {
        renderCosmicMap();
        return;
      }
      animateCamera(state.cam.x, state.cam.y, nextZoom);
    });
    $("#btn-zoom-reset").addEventListener("click", () => setScalePreset("local"));
    $("#btn-return-milkyway").addEventListener("click", () => returnToMilkyWay("milkyway"));
    $("#btn-3d-return-mw").addEventListener("click", () => returnToMilkyWay("milkyway"));
    $("#btn-3d-mw").addEventListener("click", () => returnToMilkyWay("milkyway"));

    // 3D controls
    $$(".tilt3d-btn").forEach((b) => b.addEventListener("click", () => set3DTilt(b.dataset.tilt)));
    $$(".scale3d-btn").forEach((b) => b.addEventListener("click", () => set3DScale(b.dataset.scale3d)));
    $("#btn-3d-zoom-in").addEventListener("click", () => {
      state.cam3d.targetZoom = Math.min(40, state.cam3d.zoom * 1.35);
      state.cam3d.animating = true;
    });
    $("#btn-3d-zoom-out").addEventListener("click", () => {
      const nextZoom = Math.max(minCosmicZoom($("#canvas-3d")), state.cam3d.zoom / 1.35);
      if (maybeAutoExitFocusOnZoomOut(true, nextZoom)) {
        render3DView();
        return;
      }
      state.cam3d.targetZoom = nextZoom;
      state.cam3d.animating = true;
    });
    $("#btn-3d-reset").addEventListener("click", () => {
      set3DTilt("persp");
      if (state.focusedStarId) focusStarSystem(state.focusedStarId);
      else if (state.focusedGalaxyId) focusExternalGalaxy(state.focusedGalaxyId);
      else set3DScale(state.cam3d.scale || "milkyway");
    });

    $("#btn-hz-reset").addEventListener("click", () => {
      state.hzCam = { xMin: 0.14, xMax: 3.4, yMin: 2300, yMax: 7300 };
      renderHzChart();
    });

    $("#mode-highlight").addEventListener("click", () => {
      state.filterMode = "highlight";
      $("#mode-highlight").classList.add("active");
      $("#mode-isolate").classList.remove("active");
      applyFiltersChanged();
    });
    $("#mode-isolate").addEventListener("click", () => {
      state.filterMode = "isolate";
      $("#mode-isolate").classList.add("active");
      $("#mode-highlight").classList.remove("active");
      applyFiltersChanged();
    });

    $("#orbit-schematic").addEventListener("click", () => {
      state.orbitMode = "schematic";
      $("#orbit-schematic").classList.add("active");
      $("#orbit-realistic").classList.remove("active");
      if (state.selectedId) renderInspector(BY_ID.get(state.selectedId));
      renderCosmicMap();
      render3DView();
    });
    $("#orbit-realistic").addEventListener("click", () => {
      state.orbitMode = "realistic";
      $("#orbit-realistic").classList.add("active");
      $("#orbit-schematic").classList.remove("active");
      if (state.selectedId) renderInspector(BY_ID.get(state.selectedId));
      renderCosmicMap();
      render3DView();
    });

    $$(".preset-btn").forEach((b) => b.addEventListener("click", () => applyPreset(b.dataset.preset)));

    $$(".flt-hab").forEach((cb) =>
      cb.addEventListener("change", () => {
        state.activePreset = null;
        cb.checked ? state.filters.hab.add(cb.value) : state.filters.hab.delete(cb.value);
        syncFilterUIFromState();
        applyFiltersChanged();
      })
    );
    $$(".flt-pclass").forEach((cb) =>
      cb.addEventListener("change", () => {
        state.activePreset = null;
        cb.checked ? state.filters.pclass.add(cb.value) : state.filters.pclass.delete(cb.value);
        syncFilterUIFromState();
        applyFiltersChanged();
      })
    );
    $$(".flt-gal").forEach((cb) =>
      cb.addEventListener("change", () => {
        state.activePreset = null;
        cb.checked ? state.filters.galaxy.add(cb.value) : state.filters.galaxy.delete(cb.value);
        syncFilterUIFromState();
        applyFiltersChanged();
      })
    );
    $$(".spec-chip").forEach((ch) =>
      ch.addEventListener("click", () => {
        state.activePreset = null;
        const s = ch.dataset.spec;
        state.filters.spec.has(s) ? state.filters.spec.delete(s) : state.filters.spec.add(s);
        syncFilterUIFromState();
        applyFiltersChanged();
      })
    );
    $$(".disc-chip").forEach((ch) =>
      ch.addEventListener("click", () => {
        state.activePreset = null;
        const d = ch.dataset.disc;
        state.filters.disc.has(d) ? state.filters.disc.delete(d) : state.filters.disc.add(d);
        syncFilterUIFromState();
        applyFiltersChanged();
      })
    );

    $("#slider-dist").addEventListener("input", (e) => {
      state.activePreset = null;
      const dist = sliderToMaxDistLy(e.target.value);
      state.filters.maxDistLy = dist;
      $("#val-dist").textContent = Number.isFinite(dist) ? `≤ ${fmtDistanceLy(dist)}` : "All Distances";
      syncFilterUIFromState();
      applyFiltersChanged();
    });

    $("#slider-esi").addEventListener("input", (e) => {
      state.activePreset = null;
      const esi = Number(e.target.value) / 100;
      state.filters.minEsi = esi;
      $("#val-esi").textContent = esi.toFixed(2);
      syncFilterUIFromState();
      applyFiltersChanged();
    });

    $("#btn-reset-filters").addEventListener("click", clearFilters);

    // Sidebar collapse
    $("#btn-toggle-sidebar").addEventListener("click", () => {
      closeSidebarDrawer();
      setTimeout(() => { renderCosmicMap(); render3DView(); renderHzChart(); }, 40);
    });
    $("#btn-open-sidebar").addEventListener("click", () => {
      openSidebarDrawer();
      setTimeout(() => { renderCosmicMap(); render3DView(); renderHzChart(); }, 40);
    });
    $("#drawer-backdrop")?.addEventListener("click", () => {
      closeSidebarDrawer();
    });

    // Inspector close & locate
    $("#btn-close-inspector").addEventListener("click", () => {
      $("#inspector-drawer").classList.add("hidden");
      state.selectedId = null;
      renderCosmicMap();
      render3DView();
      renderHzChart();
    });
    $("#btn-insp-locate").addEventListener("click", () => {
      const it = BY_ID.get(state.selectedId);
      if (it) {
        centerOnObject(it);
        if (isMobileViewport()) $("#inspector-drawer").classList.add("hidden");
      }
    });

    // Methodology & About modals
    $("#btn-methodology").addEventListener("click", () => {
      $("#methodology-modal").classList.remove("hidden");
      renderModalTab("human");
    });
    $("#btn-close-modal").addEventListener("click", () => $("#methodology-modal").classList.add("hidden"));
    $("#methodology-modal").addEventListener("click", (e) => {
      if (e.target === $("#methodology-modal")) $("#methodology-modal").classList.add("hidden");
    });
    $$(".modal-tab").forEach((b) => b.addEventListener("click", () => renderModalTab(b.dataset.mtab)));

    if ($("#btn-about") && $("#about-modal")) {
      $("#btn-about").addEventListener("click", () => $("#about-modal").classList.remove("hidden"));
      $("#btn-close-about").addEventListener("click", () => $("#about-modal").classList.add("hidden"));
      $("#about-modal").addEventListener("click", (e) => {
        if (e.target === $("#about-modal")) $("#about-modal").classList.add("hidden");
      });
    }

    // Global Search Autocomplete
    const searchInput = $("#global-search");
    const searchDrop = $("#search-results");
    const allSearchable = [...DATA.planets, ...DATA.stars, ...DATA.galaxies];
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      if (!q) {
        searchDrop.classList.add("hidden");
        return;
      }
      const matches = allSearchable
        .filter((x) => x.name.toLowerCase().includes(q) || (x.starName && x.starName.toLowerCase().includes(q)))
        .slice(0, 12);
      if (!matches.length) {
        searchDrop.innerHTML = `<div class="search-item"><span class="search-item-sub">No matching celestial object found.</span></div>`;
      } else {
        searchDrop.innerHTML = matches
          .map(
            (m) => `
            <div class="search-item" data-sid="${esc(m.id)}">
              <div>
                <div class="search-item-title">${esc(m.name)}</div>
                <div class="search-item-sub">${esc(m.type.toUpperCase())} ${m.starName ? "• " + esc(m.starName) : ""}</div>
              </div>
              <span class="search-item-sub">${esc(m.type === "galaxy" ? m.distanceLabel : fmtDistanceLy(m.distanceLy))}</span>
            </div>`
          )
          .join("");
        searchDrop.querySelectorAll("[data-sid]").forEach((row) => {
          row.addEventListener("click", () => {
            searchDrop.classList.add("hidden");
            searchInput.value = "";
            selectObject(row.dataset.sid, true);
          });
        });
      }
      searchDrop.classList.remove("hidden");
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-wrap")) searchDrop.classList.add("hidden");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        $("#methodology-modal").classList.add("hidden");
        if ($("#about-modal")) $("#about-modal").classList.add("hidden");
        searchDrop.classList.add("hidden");
        if (isMobileViewport()) closeSidebarDrawer();
      }
    });

    $(".workspace")?.setAttribute("data-view", state.view);
    if (isMobileViewport()) {
      closeSidebarDrawer();
    }

    setupCanvasEvents();
    setScalePreset("local");
    state.cam.zoom = state.cam.targetZoom;
    state.cam.animating = false;
    let wasMobile = isMobileViewport();
    const handleViewportResize = () => {
      const mobileNow = isMobileViewport();
      if (mobileNow && !wasMobile) closeSidebarDrawer();
      if (!mobileNow) $("#drawer-backdrop")?.classList.add("hidden");
      wasMobile = mobileNow;
      renderCosmicMap();
      render3DView();
      renderHzChart();
    };
    window.addEventListener("resize", handleViewportResize);
    window.addEventListener("orientationchange", () => setTimeout(handleViewportResize, 80));

    updateScaleReadout();
    applyFiltersChanged();

    // Animation loop for smooth camera easing & active filter pulse
    function tick() {
      if (state.view === "map" && (state.cam.animating || hasAnyActiveFilter())) {
        renderCosmicMap();
      } else if (state.view === "map3d" && state.cam3d.animating) {
        render3DView();
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  window.addEventListener("DOMContentLoaded", init);
})();
