# MallVerse — Master Development Instructions

## 1. Project Identity

- Project: MallVerse
- Type: Immersive 3D Virtual Shopping Mall
- Repository: mallverse
- Purpose: Professional full-stack developer portfolio
- Platform: Browser-based application
- Developer experience: Beginner

## 2. Project Vision

Build a highly realistic, luxury and futuristic virtual shopping mall that combines cinematic video-game-style exploration with professional e-commerce functionality.

Visual realism, creativity, smooth animations, product quality and immersive interaction are primary requirements.

## 3. Mandatory Visual Requirements

- Photorealistic 3D assets wherever achievable.
- Luxury futuristic architecture.
- Realistic exterior and interior environments.
- Accurate product geometry and proportions.
- Physically based materials.
- Realistic glass, marble, metal, leather, fabric and plastic.
- Cinematic lighting and realistic shadows.
- Environment reflections.
- Smooth camera transitions.
- Professional animations and visual effects.
- Premium and responsive website interface.
- Adjustable Low, Medium, High and Ultra graphics settings.

Basic geometric placeholders are permitted during technical testing but are not acceptable as final product models.

Product photographs must not replace interactive 3D models in the finished inspection experience.

## 4. Mall Architecture

The proposed final expansion target is four floors, twenty shops and approximately 286 products.

The customer begins outside the mall and walks through its main entrance.

The mall should eventually include:

- Realistic exterior architecture.
- Automatic entrance doors.
- Grand central atrium.
- Multiple shopping floors.
- Elevators, escalators and staircases.
- Interactive storefronts.
- Digital advertising screens.
- Indoor plants and decorative elements.
- Seating areas.
- Interactive mall directory and minimap.

## 5. Store Categories

- Electronics
- Fashion
- Footwear
- Luxury watches
- Jewellery
- Furniture
- Gaming
- Supermarket
- Food court
- Automobiles

Each category should eventually contain multiple shops where appropriate and a substantial product catalogue.

Use reusable, data-driven store and product systems rather than hardcoding every store.

## 6. Character and Camera System

Both First-Person Perspective (FPP) and Third-Person Perspective (TPP) are mandatory.

Requirements:

- Default realistic human character.
- Rigged character model.
- Natural idle, walking and running animations.
- Smooth animation transitions.
- Keyboard and mouse controls.
- Touch controls for mobile devices.
- Character collision detection.
- Third-person camera collision detection.
- Smooth FPP and TPP switching.
- Shared player position across camera modes.

## 7. Product Interaction

Products must support appropriate combinations of:

- Proximity-based interaction.
- Subtle selection indicators.
- Cinematic camera focus.
- Smooth product inspection transitions.
- 360-degree rotation.
- Zoom and close-up inspection.
- Realistic materials and reflections.
- Product variants and colour changes.
- Category-specific animations.
- Product specifications.
- Dynamic pricing.
- Add-to-cart functionality.
- Smooth return to the original player position.

## 8. Technology Stack

Frontend:
- React
- TypeScript
- Vite
- Tailwind CSS

3D rendering:
- Three.js
- React Three Fiber
- React Three Drei
- WebGL 2

Physics and animation:
- Rapier
- Three.js AnimationMixer
- GSAP where necessary
- React Three Postprocessing where necessary

Assets:
- Blender
- GLB/glTF
- PBR materials
- HDRI environment maps
- KTX2 compressed textures where appropriate

State management:
- Zustand when required

Future backend:
- Python
- FastAPI
- PostgreSQL
- SQLAlchemy
- Alembic

Testing:
- Vitest
- Playwright
- Pytest

Version control:
- Git
- GitHub
- GitHub Actions

Install technologies only when required by the approved milestone.

## 9. Development Hardware

Development machine:
- MacBook Air M2
- 8-core CPU
- 8-core GPU
- 8 GB unified memory

Software:
- Node.js 26.13.1
- npm 11.20.0
- Python 3.13.9

Optimise for limited unified memory and sustained browser rendering.

Use adaptive rendering resolution, lazy loading, scene streaming, asset disposal, texture compression, instancing, baked lighting and level-of-detail techniques where appropriate.

Do not load the entire mall or all product assets simultaneously.

Treat visual quality and frame-rate targets as measurable goals rather than guaranteed results.

## 10. E-commerce Requirements

Future functionality includes:

- Product catalogue.
- Product search and filtering.
- Product variants.
- Shopping cart.
- Wishlist.
- Customer accounts.
- Simulated checkout.
- Sandbox payment integration.
- Order history.
- Inventory management.
- Admin dashboard.

The backend must validate prices, stock, permissions and order totals.

Do not collect real payment details during prototype development.

## 11. Development Milestones

1. Planning and documentation.
2. React and TypeScript foundation.
3. Basic rendering environment.
4. One photorealistic interactive product.
5. Cinematic product inspection.
6. One realistic electronics showroom.
7. Realistic character animations.
8. FPP and TPP navigation.
9. Exterior mall and entrance.
10. Multi-floor mall architecture.
11. Additional stores and products.
12. E-commerce frontend.
13. Backend and database.
14. Administration.
15. Testing, optimisation and deployment.

Do not attempt to implement multiple milestones simultaneously.

## 12. Mandatory Execution Rules

IMPORTANT: This document describes the complete project vision. It does not authorise implementation of any feature.

- Execute only the explicitly approved task in the current prompt.
- Treat all other project requirements as background context.
- Never automatically proceed to another milestone.
- Explain proposed changes before implementation.
- Respect the developer's beginner-level experience.
- Modify only files required for the current approved task.
- Never install dependencies without approval.
- Verify dependency compatibility before installation.
- Do not access or modify files outside the active MallVerse workspace.
- Do not access or reuse the previous prototype backup without approval.
- Never execute destructive commands without explicit approval.
- Never commit or push to GitHub without approval.
- Never expose credentials or personal information.
- Never apply npm audit fix --force without approval.
- Do not bypass security approval mechanisms.
- Use only original or appropriately licensed assets.
- Maintain an asset licence register.
- Keep code modular, typed, readable and maintainable.
- Test each implemented milestone.
- Report errors and limitations accurately.
- Never claim a feature works without verification.
- Stop immediately after completing the approved task.

## 13. Task Completion Report

After every approved task, report:

1. Task completed.
2. Files created.
3. Files modified.
4. Commands executed.
5. Dependencies added.
6. Build and test results.
7. Beginner-friendly explanation.
8. Remaining issues.
9. Proposed next step.

Do not execute the proposed next step without approval.

## 14. Current Project Status

The previous unfinished prototype has been backed up separately.

The active MallVerse repository is a fresh clone.

The project is currently in the planning and documentation phase.

Application development is not yet authorised.