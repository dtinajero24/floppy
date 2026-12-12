# Floppy — Calorie Tracker

A simple calorie tracker in the style of MyFitnessPal. Type a food and its nutrition facts fill in automatically.

## How to run
It's plain HTML/JS with nothing to install. Serve the folder with any static server, for example:

```
npx serve .        # or: python3 -m http.server
```

Then open the printed address. It also works on GitHub Pages.

**Install on a phone:** open the site, then use Share → "Add to Home Screen" (iPhone) or ⋮ → "Install app" (Android). After the first visit it works with no internet: the built-in food list, your diary, water, weight and saved meals all work offline. Online food search, barcode lookups and sync wait for a connection.

`sw.js` keeps the offline copy. It always tries the network first, so updates show up on their own. If you add a new file to the app, add it to the `FILES` list in `sw.js` too.

## Features
- **Food search with auto-filled nutrition**, from three sources:
  - ~130 built-in common foods (instant, works offline)
  - USDA FoodData Central (generic and branded US foods)
  - Open Food Facts (packaged and brand-name foods worldwide)
- **Barcode scanning** with the phone camera (iPhone and Android), or type the number
- Breakfast / Lunch / Dinner / Snacks diary with serving sizes and quantities
- Calories remaining = Goal − Food + Exercise, plus carb, fat and protein bars
- Nutrition Facts label for every food
- Quick add (calories only), custom foods, recent foods, copy the day before
- Exercise log with calorie estimates
- 7-day progress and logging streak
- Weight log with a trend chart
- Water tracker (tap glasses to fill them)
- Saved meals: save a meal's foods and add them all again with one tap
- Sync across devices through a private GitHub Gist in your own account (Goals → Sync)
- Goal calculator (Mifflin-St Jeor)
- Data is saved on your device (localStorage), with export and import. Your sync token is stored only on the device and is never uploaded

## USDA API key (optional)
Search works out of the box with USDA's shared `DEMO_KEY` (about 30 searches an hour).
For heavier use, get a free key at https://api.data.gov/signup and paste it into **Goals → Settings**.

## Third-party code
`js/vendor/` contains the [barcode-detector](https://github.com/Sec-ant/barcode-detector) and [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) scanner (MIT), copied unmodified from npm. It's used in browsers without a built-in barcode scanner, such as Safari on iPhone.
