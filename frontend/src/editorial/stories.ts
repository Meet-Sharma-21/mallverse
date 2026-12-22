export const stories = [
  {
    slug: 'the-art-of-arrival',
    topic: 'Virtual mall',
    title: 'The art of arrival',
    image: 'atrium',
    description: 'From the first glimpse of glass to the open space of the Grand Atrium, a short walk through MallVerse.',
    sections: [
      ['A pause at the doors', 'On your next visit, stop scrolling just before the entrance. Look past the glass. You can already pick out the space you’re about to enter, but the door frames divide the view into narrow strips. Scroll a little further. As the doors part, those strips become one room.'],
      ['Finding a landmark', 'Once your character appears, resist the urge to head straight for a shop. Find the fountain and take a few steps to one side. The edge of the fountain moves across the distant storefronts. That small shift gives you a sense of how far away the shops are, something a floor plan can only suggest.'],
      ['Two ways to look', 'Switch to first person and look up along the balconies. Now switch back. The architecture stays put, but a person in the frame gives the room a different scale. Try the same change outside NexTech, where the broad sweep of the atrium gives way to the much smaller world of a display shelf.'],
    ],
    href: '#',
    action: 'Start at the entrance',
  },
  {
    slug: 'a-desk-for-listening',
    topic: 'Lifestyle',
    title: 'A desk for listening',
    image: 'headphones',
    description: 'An exercise in making a little room for music at the end of a working day.',
    sections: [
      ['Start with a single record', 'Pick something you want to hear from beginning to end. Close the laptop, put the phone face down and move the chair a little away from the desk. Notice what you have to reach across to pick up your headphones. That stretch of desk is where to begin.'],
      ['Leave a space the right size', 'Lay the headphones down exactly as you would after the last track. Trace the space they take up with your eye, including the curve of the headband. A clear patch that fits a notebook may still leave an ear cup hanging off the edge. If space is tight, try moving the notebook upright before adding another stand.'],
      ['The morning test', 'Leave the desk that way overnight. When you come back to work, what has to move before you can start? The best spot for the headphones might be a shelf beside you. Keep one small, permanent space within reach and the evening changeover becomes a single gesture.'],
    ],
    href: '#catalogue',
    action: 'Browse the boutique',
  },
  {
    slug: 'reading-a-reflection',
    topic: 'Technology',
    title: 'Reading a reflection',
    image: 'phone',
    description: 'How a moving line of light can explain the shape of a phone better than a front view.',
    sections: [
      ['Begin with the silhouette', 'Open a phone in the Digital Boutique. Look at the front view, then choose a different angle. You can see the outline of each corner clearly against the studio background. The point where the face curves into the edge is harder to pin down. For that, look at the light.'],
      ['Turn slowly', 'Select 3D and drag the model a little at a time. Follow one bright streak along the rim. A small change in angle can carry it from one side of a rounded edge to the other. On a broad, flat surface, a much larger patch can brighten all at once. You’re seeing the shape through the way it reflects its surroundings.'],
      ['Where the image ends', 'Return to the stills and find the same corner. You may now spot a bevel that was easy to miss the first time. A rendered highlight is a useful clue to the shape of the model. For the material of the actual product, look for a written specification.'],
    ],
    href: '#catalogue',
    action: 'Try the gallery',
  },
  {
    slug: 'the-second-look',
    topic: 'Shopping',
    title: 'The second look',
    image: 'laptop',
    description: 'A more deliberate way to compare laptops, starting with what’s already in your bag.',
    sections: [
      ['Pack for tomorrow', 'Put the things you take on an ordinary day on the table. Include the charger, the adapter you keep borrowing and the cable that connects to the display at work. It’s a small collection, but it gives you a remarkably precise list of questions to ask of a new laptop.'],
      ['Look along the edges', 'In the gallery, find an angle that shows the side of the laptop. Zoom in and follow the line from hinge to front corner. Where would the charging cable run across your desk? Would a plug sit beside your mouse? Use the view to plan the layout, then check written specifications for connector types and capabilities.'],
      ['Compare like with like', 'Go back to the product details. Write down the selected configuration, its price and its availability together. Repeat for the other laptop on your list. It’s surprisingly easy to remember the price of the first configuration and the features of the last one. Keeping each set on a single line helps.'],
    ],
    href: '#help/shopping',
    action: 'Read the shopping guide',
  },
] as const

export type Story = typeof stories[number]
