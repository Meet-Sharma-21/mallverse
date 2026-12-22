export type Guide = {
  slug: string
  title: string
  questions: [string, string][]
}

export const guides: Guide[] = [
  {
    slug: 'visiting', title: 'Visiting the mall',
    questions: [
      ['How do I walk into the atrium?', 'Select the MallVerse logo to start outside. Scroll down or swipe up to travel through the glass doors. You can reverse direction before entry. Keep going until your character appears in the Grand Atrium.'],
      ['How do I move and change cameras?', 'Drag to look around. Use W, A, S, D or the arrow keys to move and hold Shift to run. On touchscreens use the joystick and hold Sprint. Press V or open Menu and choose Camera to switch between first and third person. Scroll or pinch in third person to change distance.'],
      ['Which stores can I visit?', 'Choose Explore and use the arrows or swipe between storefronts. Select a floor for a guided view. Choose Visit NexTech to reach the electronics showroom. Planned stores are available to view from outside only. Choose Resume walk to leave the tour.'],
    ],
  },
  {
    slug: 'shopping', title: 'Shopping & galleries',
    questions: [
      ['Can I shop without entering the mall?', 'Choose Shop in the header to open the Digital Boutique directly. Search or filter the collection, then select a product to view its gallery and details.'],
      ['How do I see another angle?', 'Choose a thumbnail for a different view. Select the large image to zoom, drag to pan and select again to zoom out. For a free look, choose 3D · 360° and drag to rotate. Select any thumbnail to return to a still image.'],
      ['Where do I check price and availability?', 'Choose the options on the product page and check the displayed price and availability for that combination. When live information is unavailable, treat catalogue details as a preview.'],
      ['How do I save an item or add it to my bag?', 'Choose a variant in the boutique or while inspecting a product in NexTech. Select Save to keep it in your wishlist or Add to bag to add one. Open the bag in the header to switch lists, move available items or change quantities. Both lists stay in this browser when local storage is available. Stock is never reserved.'],
      ['Can I place an order?', 'The boutique currently supports browsing and product inspection. Checkout, payments and order services are unavailable.'],
    ],
  },
  {
    slug: 'access', title: 'Accessibility & display',
    questions: [
      ['How can I reduce motion?', 'Enable reduced motion in your device’s accessibility settings. Page transitions and automatic gallery rotation will be reduced. For a still experience, choose Shop and use the gallery thumbnails.'],
      ['Can I navigate with a keyboard?', 'Use Tab and Shift + Tab to move between links and controls. Press Enter to follow a link and Escape to dismiss the menu. In the mall, the arrow keys move your character. For a text list of stores, open Menu and select Mall directory.'],
      ['What if the mall runs slowly or won’t open?', 'While walking, open Menu and set Graphics to Low. If the scene cannot start, try a browser with WebGL 2 and hardware acceleration enabled. You can still read the Journal and use the boutique’s still images without 3D.'],
    ],
  },
]
