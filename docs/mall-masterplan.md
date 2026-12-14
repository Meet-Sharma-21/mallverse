# MallVerse — Master Architectural Blueprint

Phase 10.1A · Proposed virtual architecture · Implementation baseline `73a13c3`

## 1. Architectural concept

MallVerse is a four-level luxury retail destination organised around a skylit central atrium. A paved pedestrian plaza leads to a tall, curved glass façade and a champagne-gold entrance canopy. Inside, a single loop on each level connects five storefronts to two vertical circulation cores. The ground-floor entrance opens on the atrium axis, with NexTech immediately accessible from the west concourse. Upper floors overlook the atrium and use the same circulation layout so visitors can orient themselves after changing levels.

Use a restrained palette of warm metal, clear neutral glass and pale stone. Put the primary MallVerse wordmark on the south canopy fascia, visible from the exterior spawn. Use smaller level and tenant signs along the concourses. Place planters, seating and directory kiosks in designated pockets along the edges of circulation routes.

## 2. Dimensioned building and site

Each world unit is one metre. Coordinates are right-handed Three.js coordinates. **+X is east, +Y is up, +Z is south**. Ground datum is `Y=0` at the centre of the atrium. The tables use X/Z ranges for plan bounds and the level elevation for Y. Store widths run along their façades, with depth measured inward from the frontage. Store bounds describe the tenant planning rectangle. Allow for wall and assembly thickness in the tenancy and adjacent fit-out zones.

| Element | Planning dimensions and coordinates |
|---|---|
| Main building | 120 m east–west × 90 m north–south maximum footprint, X −60…60 and Z −45…45. This is the bounding envelope for the curved shell. |
| South glass façade | Central entrance bay X −8…8 at Z 45. Curved wings recede toward Z 43 by X ±60. Keep the shell south of the tenant limit at Z 42 for envelope depth, structure and servicing. Final curve and mullion spacing require a section study. |
| Roof | Main roof structure at Y 24.5, parapet to Y 25.5, atrium skylight crest up to Y 28. Reserve the height above level ceilings for services, ceiling buildup and structural depth. |
| Atrium | 40 × 34 m, X −20…20 and Z −17…17. Walkable at ground level. Open through levels 1–3 to the skylight. Guards and kerbs fit inside the reserved opening edge. |
| Atrium loop | Nominal 10 m concourse on each side between the opening and outer rectangle X −30…30, Z −27…27. On the east and west sides, transport reservations reduce the guaranteed unobstructed plan width to 5 m. |
| Main entrance | South-facing. Vestibule X −6…6, Z 38…45, with door lines at Z 45 and Z 40. Reserve an 8 m wide × 3.6 m high portal at each line. Two 3.6 m clear sliding-door lanes are centred at X ±2.2 with a 0.8 m centre divider. Keep the full threshold at Y 0. |
| Canopy | 36 m wide × 10 m projection, X −18…18, Z 45…55, 5 m minimum underside height over the public route. Final supports stay outside the clear approach. |
| Exterior plaza | 128 × 32 m, X −64…64, Z 45…77. Keep X −6…6 clear from plaza boundary to lobby, except the designed door dividers. Planting and seating pockets occupy X −55…−14 and X 14…55, Z 49…70. Reserve a flush route along the façade between pockets and canopy. |
| Exterior spawn | `(0, 0, 65)`, facing north (world −Z, yaw π under the existing +Z forward convention). The entrance and MallVerse sign are in front. Visitors can follow either lane around the central divider. |

| Floor | Finished floor Y | Clear public ceiling above floor | Use |
|---|---:|---:|---|
| G · Arrival | 0.0 m | 5.4 m | Entrance, arrival hall, atrium floor and five retail anchors. NexTech has its existing 4.5 m interior height. |
| L1 · Style | 6.5 m | 4.8 m | Fashion, footwear, watches and jewellery. |
| L2 · Design and technology | 12.5 m | 4.8 m | Gaming, electronics, furniture, footwear and fashion. |
| L3 · Dining and living | 18.5 m | 4.8 m | Four food venues and one furniture shop. Shared dining seating uses the south terrace outside the circulation loop. |

Public ceiling heights apply under typical slabs. The atrium has an uninterrupted view to the roof, and canopies, signs and light fittings sit outside the reserved headroom over walking routes.

## 3. Store allocation and placement

Each row is one proposed store. Names are working names. Destination IDs are unique and stable. For each entrance, the table gives its centre `(X, Z)`, outward facing direction toward the concourse, and nominal opening width. A customer enters opposite that direction. Standard openings reserve 4 m clear, with a 6 m opening for the auto gallery and NexTech's existing 3.8 m nominal portal. All entrances sit at their level's finished floor elevation.

| Floor | Store and stable ID | Category | Frontage × depth (m) | X range | Z range | Entrance (X, Z) · faces · width (m) | Target products |
|---|---|---|---:|---|---|---|---:|
| G | NexTech · `nextech` | Electronics | 18 × 20 | −50…−30 | −29…−11 | (−30, −20) · E · 3.8 nominal | 24 |
| G | Harvest Hall · `harvest-hall` | Supermarket | 31 × 25 | 30…55 | −42…−11 | (30, −20) · W · 4 | 34 |
| G | Aurel Atelier · `aurel-atelier` | Fashion | 31 × 25 | −55…−30 | 11…42 | (−30, 20) · E · 4 | 18 |
| G | Vector Motor Gallery · `vector-motor-gallery` | Automobiles | 31 × 25 | 30…55 | 11…42 | (30, 20) · W · 6 | 8 |
| G | Lumen Jewels · `lumen-jewels` | Jewellery | 36 × 15 | −18…18 | −42…−27 | (0, −27) · S · 4 | 12 |
| L1 | Meridian Time · `meridian-time` | Luxury Watches | 31 × 25 | −55…−30 | −42…−11 | (−30, −20) · E · 4 | 12 |
| L1 | Vela Jewellery · `vela-jewellery` | Jewellery | 31 × 25 | 30…55 | −42…−11 | (30, −20) · W · 4 | 14 |
| L1 | Silhouette House · `silhouette-house` | Fashion | 31 × 25 | −55…−30 | 11…42 | (−30, 20) · E · 4 | 16 |
| L1 | Stride Studio · `stride-studio` | Footwear | 31 × 25 | 30…55 | 11…42 | (30, 20) · W · 4 | 14 |
| L1 | Calibre Gallery · `calibre-gallery` | Luxury Watches | 36 × 15 | −18…18 | −42…−27 | (0, −27) · S · 4 | 8 |
| L2 | Orbit Arcade · `orbit-arcade` | Gaming | 31 × 25 | −55…−30 | −42…−11 | (−30, −20) · E · 4 | 16 |
| L2 | Signal Lab · `signal-lab` | Electronics | 31 × 25 | 30…55 | −42…−11 | (30, −20) · W · 4 | 16 |
| L2 | Form & Grain · `form-and-grain` | Furniture | 31 × 25 | −55…−30 | 11…42 | (−30, 20) · E · 4 | 16 |
| L2 | Tread Collective · `tread-collective` | Footwear | 31 × 25 | 30…55 | 11…42 | (30, 20) · W · 4 | 12 |
| L2 | Iris Collective · `iris-collective` | Fashion | 36 × 15 | −18…18 | −42…−27 | (0, −27) · S · 4 | 12 |
| L3 | Saffron Table · `saffron-table` | Food Court | 31 × 25 | −55…−30 | −42…−11 | (−30, −20) · E · 4 | 14 |
| L3 | Ember Kitchen · `ember-kitchen` | Food Court | 31 × 25 | 30…55 | −42…−11 | (30, −20) · W · 4 | 12 |
| L3 | Velvet Crumb · `velvet-crumb` | Food Court | 31 × 25 | −55…−30 | 11…42 | (−30, 20) · E · 4 | 10 |
| L3 | Citrus & Steam · `citrus-and-steam` | Food Court | 31 × 25 | 30…55 | 11…42 | (30, 20) · W · 4 | 10 |
| L3 | Stillroom Living · `stillroom-living` | Furniture | 36 × 15 | −18…18 | −42…−27 | (0, −27) · S · 4 | 8 |

| Floor | Stores | Tenant planning area | Product target |
|---|---:|---:|---:|
| G | 5 | 3,225 m² | 96 |
| L1 | 5 | 3,640 m² | 64 |
| L2 | 5 | 3,640 m² | 72 |
| L3 | 5 | 3,640 m² | 54 |
| **Total** | **20** | **14,145 m²** | **286** |

Product counts are final catalogue targets. Each tenant can display a subset of its catalogue at a time. NexTech retains its eight current electronics entries and approved display positions. Its eventual target can be served through display rotation and the directory or catalogue without adding fixtures to this layout.

### Text floor plans

North is up and west is left. Side stores face the adjacent concourse. The north-centre store faces south onto the north link. The diagrams are schematic. Use the coordinate table for modelling.

```text
G · ARRIVAL
                           LUMEN JEWELS
   NEXTECH          ╔══════ north link ═══════╗         HARVEST HALL
   West core ───────║ ES-W  atrium event  ES-E ║─────── East core
   AUREL ATELIER    ╚══════ south link ═══════╝         VECTOR MOTOR GALLERY
                              Lobby
                       Automatic entrance
                       Plaza · exterior spawn

L1 · STYLE
                          CALIBRE GALLERY
   MERIDIAN TIME    ╔══════ north link ═══════╗         VELA JEWELLERY
   West core ───────║ ES-W   atrium void  ES-E ║─────── East core
   SILHOUETTE HOUSE ╚══════ south link ═══════╝         STRIDE STUDIO
                        South outlook

L2 · DESIGN AND TECHNOLOGY
                          IRIS COLLECTIVE
   ORBIT ARCADE     ╔══════ north link ═══════╗         SIGNAL LAB
   West core ───────║ ES-W   atrium void  ES-E ║─────── East core
   FORM & GRAIN     ╚══════ south link ═══════╝         TREAD COLLECTIVE
                        South outlook

L3 · DINING AND LIVING
                         STILLROOM LIVING
   SAFFRON TABLE    ╔══════ north link ═══════╗         EMBER KITCHEN
   West core ───────║ ES-W   atrium void  ES-E ║─────── East core
   VELVET CRUMB     ╚══════ south link ═══════╝         CITRUS & STEAM
                        Indoor dining terrace
```

### Transport reservations and public paths

| Reservation | Plan bounds and access |
|---|---|
| West core `core-west` | X −47…−30, Z −9…9, through all levels. Concourses connect at (−30, 0). 17 × 18 m envelope for lifts, a stair and a shared landing. |
| East core `core-east` | X 30…47, Z −9…9, through all levels. Concourses connect at (30, 0). Same reserved uses as west. |
| Lift and stair rooms within each core | West lift bank X −45…−39, Z −7…−2 (6 × 5 m). West stair X −45…−35, Z 1…7 (10 × 6 m). Mirror the X ranges for the east core. Keep a 5 m deep public landing strip next to each concourse within the core envelope. Final shaft, stair and door clearances need section design. |
| Escalator corridors `es-west` and `es-east` | X −25…−21 and X 21…25, respectively, Z −12…12. Each 4 × 24 m bay reserves equipment and both ends for connections between consecutive levels. Allow up to 11.3 m horizontal travel for a 6.5 m rise at a provisional 30° slope, then test manufacturer-style landing and overhead allowances in section. Place landings within the reservation with exits at Z ±12. |
| Clear side bypasses | X −30…−25 and X 25…30 alongside the escalators. Size is 5 m before character clearance. Frontages and core thresholds open onto this side of the concourse. |
| North and south links | Z −27…−17 and Z 17…27, joining both side bypasses. The southern link connects to arrival at G, outlook pockets on L1 and L2, and indoor dining seating beyond Z 27 on L3. |

The primary circulation lines run at X ±27.5 and Z ±22. Side store doors connect to the loop at Z ±20, the north-centre door connects at X 0, and the cores connect at Z 0. From spawn, take either entrance lane through the vestibule, follow the lobby spine north to the south link, then walk the loop to any ground-floor storefront. The two lift cores supply a step-free path to each upper loop in the final layout. Until a vertical route is functional, keep its doorway or slab opening physically closed and mark that destination as planned in the directory. For the ground floor, use the south link as the continuous public route even when the atrium floor hosts temporary displays.

### NexTech placement and coordinates

The existing NexTech zone measures **18 × 20 × 4.5 m** with its entry on local +Z at `z=10`. Its structural thickness and 1.32 m apron extend beyond its nominal tenant rectangle. Allow a 0.25 m service tolerance beyond the structural rear and side faces, and treat the full apron as shared walkable concourse. Keep adjacent wall, floor, ceiling, signs and finishes clear of the installed showroom envelope.

- Place local origin at world `(-40, 0, -20)` and rotate **+90° around Y**. World position is `(-40 + localZ, localY, -20 - localX)`; world yaw is local yaw + π/2. Apply the same mapping to the showroom architecture, display positions, local lights, bounds and saved viewpoints.
- The local portal `(0, 0, 10)` maps to **(−30, 0, −20)** with outward +X. The apron reaches world X **−28.68**. Its modelled finish is 10 mm below the showroom walking datum. Keep player support continuous at Y 0 and detail a shallow mall-side transition to the existing finish, with adjacent surfaces meeting edge to edge. [Showroom geometry](../frontend/src/world/nextech/architecture.ts)
- The standalone showroom spawn `(-1.25, 0, 0.4)` maps to `(-39.6, 0, -18.75)` at yaw π/2 + 0.35 rad. Retain it for standalone testing. The mall start uses the exterior spawn and enters NexTech by walking through the existing portal.
- Preserve the glass, product displays and local dimensions. The current standalone collision bounds include virtual apron edges. In the future mall connection, activate the shared concourse collider set before replacing the standalone apron containment with the portal boundary for the loaded zone. Keep the original containment in standalone mode.

## 4. Navigation, collision and zone transitions

The current application uses a lazy-loaded showroom route. NexTech owns its player transform, look controls and animation. `ShowroomMovement` combines keyboard and touch input, then feeds the existing locomotion and swept collision resolver. The showroom camera uses architecture and display bounds for clearance. Dedicated product inspection swaps canvases and restores a saved showroom view. Use this as the integration baseline and preserve its keyboard, mobile, camera, animation and inspection behaviour. [Technical architecture](architecture.md) · [Current movement wiring](../frontend/src/world/nextech/ShowroomMovement.tsx) · [Showroom and inspection handoff](../frontend/src/world/nextech/NexTechShowroom.tsx)

1. Move ownership of the authoritative player transform, pose and look state to the future mall session. Each movement frame resolves collisions, updates the character and animation, then positions the camera. Keep frame-by-frame motion outside React state. FPP and TPP share the transform and crossing a threshold leaves world position, heading and camera orientation continuous.
2. Divide the mall into exterior plaza and shell, vestibule, atrium and level concourse bays, tenant zones, and individual lift, stair and escalator connectors. Give each shared threshold a portal ID, adjacent zone IDs, crossing plane, clear opening and readiness state. Load the next zone's walkable surface and collision proxies before allowing entry. Use a boundary and a visible loading state at a closed threshold. Keep both sides active during crossing and release the old zone after a short overlap to avoid load churn at the seam.
3. Precompute metre-based player blockers once per loaded zone and index them by floor and nearby sector. Reuse the current swept horizontal solver and its body radius of 0.30 m and height of 1.78 m. Feed plaza edges, structure, glazing, guards, closed door panels and fixture proxies into it. Approximate curved walls with conservative short segments or a future collider that follows the actual surface. Ensure seams between segments cannot leak or catch the player. Use stable IDs at a shared threshold so the same blocker appears once. Keep collision authoritative when graphics detail changes.
4. Keep ground-floor navigation level. On future upper floors, add a walkable support height, drop prevention at atrium edges, and transport transitions that assign the correct floor and airborne or supported state as appropriate. The existing X/Z sweep handles horizontal contacts. Stairs, lifts, escalators, moving door panels and falling require additional implementation and tests. Reserve threshold space outside the leaf tracks. Door leaves must stay blocked until clear and stay open while the player's body overlaps the doorway.
5. Use the existing FPP eye height of 1.66 m and TPP orbit settings (3.3 m default, 1.8–5 m requested range). Provide unobstructed eye lines at doors and core lobbies. Build camera clearance from both loaded sides of a threshold, including glass, ceiling edges and railings. Shorten the rig on obstruction and ease it back, allowing it to contract below the requested range in tight passages. Validate near-plane corners at portrait and wide aspect ratios. Cinematic inspection uses its existing safe-path validation and fade fallback. It saves the world pose, yaw, camera, floor, zone and owning product variant, suspends movement, and restores them after the return surface and collisions are ready.
6. Future directory and minimap data should include stable level, zone, tenant, connector and portal IDs, zone footprints, floor elevations, walkable polygons and voids, doorway centre and outward normal, landings, spawn, category, store name and availability. Store walkable links as a floor-tagged graph with distances and step-free/closure flags. Share these data with loading and wayfinding. A connector only appears as a usable route when both endpoints and its movement mode are ready.

## 5. Rendering and performance strategy

Design for the MacBook Air M2 with 8 GB unified memory. Stream the player’s current zone and nearby visible zones into one active WebGL canvas. Reuse the existing demand-rendering wakeups for movement, touch, camera, product transitions and animation. When entering dedicated inspection, suspend the world and hand the only canvas slot to the existing viewer. Restore the world from the saved session after its render and collision data are ready.

| Area | Proposed approach |
|---|---|
| Zone visibility | Keep low-cost atrium and shell silhouettes visible across floors. Activate full tenant interiors only when nearby and visible through a storefront, or when the tenant is occupied. Load a candidate next zone with bounded concurrency, prioritising collision and basic surfaces before dressing and products. Use frustum and portal visibility plus entry/exit hysteresis at boundaries. Cancel or deprioritise obsolete work when the player changes direction. |
| Repeated architecture | Build modules for glazing bays, mullions, stone panels, railings, slab edges and seating supports. Instance by material and geometry within visibility sectors to keep culling useful. Reuse PBR texture sets across zones with metre-scaled UVs. Partition transparent glass so sorting remains manageable. |
| LOD | Provide simple distant shells, medium modular storefronts, and detailed near materials and displays. Choose distance and screen-size thresholds through profiling, with hysteresis at changes. Retain stable collision and navigation proxies at every LOD. Full-detail product assets load on inspection demand. |
| Lighting | Bake or cache repeated indirect illumination and static shadows per zone. Reuse reflection probes per lighting region and refresh only at planned scene changes. Keep the existing character shadow strategy and limit real-time shadow casters near the player. Join neighbouring lighting volumes at thresholds to reduce visible seams. |
| Memory | Use the existing reference-counted asset ownership pattern. Current retained decoded-data estimates are capped by cache policy at 16 prepared showroom entries / 64 MiB and 3 inspection entries / 256 MiB when eligible for eviction. Active and in-flight resources can exceed those targets temporarily. Give mall zones a shared residency and upload budget that counts active, warm and in-flight resources together. Start with one detailed active tenant and at most one warm detailed neighbour, then calibrate a byte budget with device profiles. Release inactive scenes, geometry, textures and render targets when ownership ends. Track decoded and estimated GPU bytes separately, including texture mipmaps and framebuffer costs. |
| Graphics settings | Plan Low, Medium, High and Ultra presets for DPR ceiling, LOD, shadow resolution and distance, and reflections. Start profiling with the current 1.5 DPR ceiling and derive defaults from device measurements. The presets preserve navigation, collision, control usability and access to full-detail inspection. |
| Validation | Profile outdoor panorama, moving through doors, atrium overlook, arrival at a store and repeated inspection returns. Record frame-time percentiles, CPU preparation, uploads, draw calls, visible triangles, texture residency and disposal. Use headless tests for regressions and measure sustained frame time and memory pressure on physical M2 hardware before accepting presets. Keep production on licensed assets and the existing premium-preview isolation. |

## 6. Exterior material palette

| Surface | Proposed finish and material behaviour |
|---|---|
| Curved façade | Neutral low-tint glazing with restrained reflections and visible mullions. Use a lightweight glass material and a coarse interior layer at distance. Add contrast markings around active door lanes. |
| Canopy, fins and sign | Champagne-gold anodised aluminium with directional brushing and satin roughness. Use controlled highlights at seams and bevels, with warm recessed lighting under the canopy. |
| Plinth and slab edges | Honed charcoal basalt or sintered stone, with restrained roughness variation. Pair with dark titanium or graphite metal for fixings. |
| Plaza | Light warm-grey flamed stone with subtle texture, consistent panel joints and matte slip-resistant visual character. Use darker flush bands to guide the central route. |
| Landscaping and seating | Dark stone planter edges, low groundcover near sight lines, and restrained trees outside the approach corridor. Use satin metal and weathered timber accents on seating. |
| MallVerse identity | Backlit warm-white letters on dark bronze fascia, champagne-gold edging and consistent secondary wayfinding. Keep the logo readable under daylight and evening lighting. |

Palette entries are material specifications for future licensed or original assets. Final swatches, UV scale, glass tint and emissive intensity need daylight and evening review during the relevant construction phases.

## 7. Sequential construction roadmap

| Order | Construction package | Acceptance gate |
|---|---|---|
| 1 | Exterior greybox | Meter-accurate envelope, curved façade massing, plaza, canopy and entrance portal from the exterior spawn. Verify approach, silhouette and camera scale in both perspectives. |
| 2 | Entry and ground concourse | Build the vestibule, connected ground loop and walkable atrium floor. Prove zone handoff and safe temporary boundaries, then connect NexTech through its existing portal. |
| 3 | Exterior materials and automatic doors | Refine glazing, paving, lighting, landscaping and brand signage. Validate clear door lanes, readiness gating and anti-trapping behaviour across supported input types. |
| 4 | Upper shells and circulation | Build upper decks with guarded openings. Bring lifts online for a step-free route before opening upper destinations. Add and separately verify stairs and escalators. |
| 5 | Tenant, directory and catalogue expansion | Add one zone at a time, test entry and inspection, add validated entries to the floor graph, and grow catalogue coverage toward the per-store targets. |
| 6 | Visual polish and performance | Verify sight lines and signs, tune LOD and graphics presets on target hardware, and stress-test streaming memory and inspection restoration as occupancy grows. |

## 8. Schematic validation and open decisions

- Checked the 20 store rectangles against each other on their own floors, the building envelope, the atrium opening, and stair/lift and escalator reservations. The 20 IDs are unique, the product counts sum to 286, and the total tenant area is 14,145 m².
- Checked each entrance centre, outward orientation and nominal width against its assigned façade, then checked its approach segment to the atrium loop against the reservations. All 20 entrances connect in plan. The loop centre lines at X ±27.5 and Z ±22 clear the reserved obstacles. The 5 m minimum clear side bypass allows 4.4 m of lateral centre travel for the 0.60 m diameter collision body.
- The main entrance has two 3.6 m clear lines of travel, with 3.0 m of centre travel per lane after body clearance. A turn from X 0 to either lane before the threshold bypasses the centre divider. The level route connects the plaza to every ground-floor entrance. Future lift connections supply the step-free path to each level. Room contents, crowds and door motion need validation during construction.
- NexTech fits after rotation. Its apron is inside the nominal concourse and remains walkable. Its geometry and outer projections require a flush interface and reserved assembly tolerance. Detailed checks should use the actual storefront posts to measure the clear width through its nominal 3.8 m portal.
- Design decisions still open include façade curvature and mullion spacing, structural grid and slab buildup, skylight geometry, core section and escalator stacking, secondary exits and service routes, plant and kitchen space, vehicle delivery access, final fit-outs, and physical-device memory budgets. The masterplan is for a browser simulation. It has schematic fit and route checks, with detailed engineering, accessibility, egress and sight-line checks deferred to later design.

**Recommended next construction phase** Build the exterior greybox and verify the plaza-to-entrance route from the exterior spawn in FPP and TPP before committing to glass curvature or exterior finishes.
