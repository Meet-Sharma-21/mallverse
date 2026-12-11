# MallVerse — Technical Architecture

Version: 1.0
Status: Initial architecture specification

## 1. Architecture Objective

Develop a modular, scalable, browser-based 3D virtual shopping mall with photorealistic assets, luxury futuristic architecture, cinematic interactions and full-stack e-commerce functionality.

The application must support both first-person and third-person perspectives.

## 2. Architecture Principles

- Modular and reusable components.
- Separation of rendering and business logic.
- Data-driven stores and products.
- Progressive development.
- Performance-aware rendering.
- Responsive and accessible interfaces.
- Secure backend validation.
- Independently testable modules.

## 3. Frontend Architecture

Technologies:

- React
- TypeScript
- Vite
- Tailwind CSS

Responsibilities:

- Website navigation.
- User interface.
- Product catalogue.
- Shopping cart.
- Customer dashboard.
- Graphics settings.
- Communication with backend APIs.

## 4. Rendering Engine

Technologies:

- Three.js
- React Three Fiber
- React Three Drei
- WebGL 2

Responsibilities:

- Scene rendering.
- Model loading.
- Lighting and shadows.
- Environment reflections.
- PBR materials.
- Camera management.
- Cinematic post-processing.
- Adaptive rendering resolution.

## 5. World Engine

The world engine manages:

- Exterior mall architecture.
- Main entrance.
- Automatic doors.
- Interior atrium.
- Multiple shopping floors.
- Stores and product displays.
- Elevators and escalators.
- Environmental decorations.
- Collision boundaries.
- Scene loading and unloading.

Use a reusable zone-based architecture. Load only the assets required for the player's current location and nearby visible areas.

## 6. Player Engine

The player engine manages:

- Player position and movement.
- Keyboard and mouse input.
- Mobile touch controls.
- Physics and collision detection.
- First-person camera.
- Third-person camera.
- Realistic rigged character.
- Character animation states.
- Camera switching.

Both camera modes must share the same player state.

Use Rapier for physics when required.

## 7. Product Interaction Engine

The product interaction engine manages:

- Product proximity detection.
- Product selection.
- Cinematic camera transitions.
- Dedicated product inspection.
- Rotation and zoom.
- Material and colour variants.
- Product-specific animations.
- Product information overlays.
- Add-to-cart interaction.
- Return to the original player position.

Product inspection should use detailed interactive 3D models rather than static photographs.

## 8. Asset Pipeline

The asset pipeline must support:

- Blender source models.
- GLB and glTF runtime models.
- Physically based materials.
- HDRI environment maps.
- Skeletal character animations.
- Compressed textures.
- Geometry optimisation.
- Multiple levels of detail.
- Asset licence tracking.

Every externally sourced asset must have a verified licence before redistribution.

Basic geometry may be used for technical testing but not as a replacement for final realistic product assets.

## 9. Graphics Optimisation

Target development hardware:

- Apple M2.
- 8-core GPU.
- 8 GB unified memory.

Optimisation strategies:

- Adaptive device pixel ratio.
- Baked static lighting.
- Lazy-loaded assets.
- Instanced repeated geometry.
- Texture compression.
- Level of detail.
- Frustum culling.
- Zone-based loading.
- GPU resource disposal.
- Limited dynamic lights.
- Configurable post-processing.

Provide Low, Medium, High and Ultra graphics presets.

Default graphics quality should be selected through performance testing rather than assuming every device supports Ultra mode.

## 10. State Management

Use local React state for simple component behaviour.

Introduce Zustand when shared application state becomes necessary.

Shared state may include:

- Player position.
- Camera perspective.
- Current mall zone.
- Selected product.
- Shopping cart.
- Graphics preferences.
- User session.

Do not store frame-by-frame player movement in React state if this causes unnecessary rendering.

## 11. Commerce Architecture

The commerce module will eventually support:

- Stores.
- Categories.
- Products.
- Product variants.
- Search and filtering.
- Cart.
- Wishlist.
- Checkout.
- Orders.
- Inventory.

The 2D catalogue and 3D environment must share the same product data and shopping cart.

The backend must be the authoritative source for prices, inventory and order totals.

## 12. Backend Architecture

Future technologies:

- Python.
- FastAPI.
- PostgreSQL.
- SQLAlchemy.
- Alembic.

Use a modular monolithic backend initially.

Proposed modules:

- Authentication.
- Users.
- Stores.
- Products.
- Inventory.
- Cart.
- Orders.
- Payments.
- Administration.

Communication between frontend and backend will use REST APIs over HTTPS.

Do not introduce the backend during the initial rendering milestone.

## 13. Proposed Folder Structure

mallverse/
- frontend/
  - public/
  - src/
    - components/
    - pages/
    - engine/
    - world/
    - player/
    - products/
    - interactions/
    - commerce/
    - state/
    - services/
    - types/
- backend/
- assets-source/
- docs/
- tests/
- .github/
- AGENTS.md
- README.md
- LICENSE
- .gitignore

Create folders only when required by the approved development milestone.

## 14. Testing Architecture

- Vitest for unit testing.
- Playwright for browser-based end-to-end testing.
- Pytest for future backend testing.
- Manual visual quality inspection.
- Frame-rate and memory profiling.
- Cross-browser compatibility testing.
- Accessibility testing.
- Security testing.

## 15. Initial Rendering Milestone

The first development milestone is limited to:

1. Initialise the React and TypeScript frontend.
2. Configure the required rendering dependencies.
3. Create a minimal working 3D scene.
4. Verify the development server.
5. Verify the production build.

The next milestone will introduce one detailed, realistically rendered 3D product.

Do not build the entire shopping mall before validating the rendering foundation and visual quality.

## 16. Architecture Status

This architecture is an initial technical baseline. Changes must be documented and approved before implementation.

The architecture document does not authorise application development.