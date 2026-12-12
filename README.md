# Floppy — Calorie Tracker

A simple calorie tracker in the style of MyFitnessPal. Type a food and its nutrition facts fill in automatically.

## How to run
It's plain HTML/JS with nothing to install. Serve the folder with any static server, for example:

```
npx serve .        # or: python3 -m http.server
```

Then open the printed address. It also works on GitHub Pages. On a phone, use "Add to Home Screen" to get an app icon.

## Features
- **Food search with auto-filled nutrition**, from three sources:
  - ~130 built-in common foods (instant, works offline)
  - USDA FoodData Central (generic and branded US foods)
  - Open Food Facts (packaged and brand-name foods worldwide)
- **Barcode lookup**: type the number, or scan with the camera (Chrome/Android)
- Breakfast / Lunch / Dinner / Snacks diary with serving sizes and quantities
- Calories remaining = Goal − Food + Exercise, plus carb, fat and protein bars
- Nutrition Facts label for every food
- Quick add (calories only), custom foods, recent foods, copy the day before
- Exercise log with calorie estimates
- 7-day progress and logging streak
- Goal calculator (Mifflin-St Jeor)
- Data is saved on your device (localStorage), with export and import

## USDA API key (optional)
Search works out of the box with USDA's shared `DEMO_KEY` (about 30 searches an hour).
For heavier use, get a free key at https://api.data.gov/signup and paste it into **Goals → Settings**.
