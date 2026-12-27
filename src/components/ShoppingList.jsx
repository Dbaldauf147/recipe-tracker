import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { loadIngredients, saveIngredientsToFirestore, INGREDIENT_FIELDS, ingredientRowByName } from '../utils/ingredientsStore.js';
import { saveField, loadField } from '../utils/firestoreSync';
import { SIZE_GRAMS, WEIGHT_TO_G } from '../utils/units.js';
import { unitWeightGrams, defaultUnitWeight, pluralizeUnit, normalizeUnitName, isAlreadyPlural, UNIT_SIZES } from '../utils/unitWeights.js';
import { suggestIngredientNames } from '../utils/suggestIngredientName.js';
import styles from './ShoppingList.module.css';
import { parseQuantity } from '../utils/parseQuantity';

// Human labels for every trackable ingredient field, keyed for O(1) lookup.
const FIELD_LABEL = Object.fromEntries(INGREDIENT_FIELDS.map(f => [f.key, f.label]));
// Nutrition facts shown (in order) in the ingredient info popup — only those
// with a value render.
const POPUP_NUTRITION_KEYS = [
  'calories', 'protein', 'carbs', 'fat', 'saturatedFat', 'sugar', 'addedSugar',
  'fiber', 'sodium', 'potassium', 'calcium', 'iron', 'magnesium', 'zinc',
  'vitaminB12', 'vitaminC', 'leucine', 'omega3',
];

function parseFraction(str) {
  if (str == null || str === '') return 0;
  // Quantities can arrive as numbers (Firestore-stored values, friend-shared
  // meals) — coerce before string ops so a numeric qty doesn't crash the list.
  if (typeof str === 'number') return Number.isFinite(str) ? str : 0;
  const s = String(str).trim();
  const mixed = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return parseInt(mixed[1]) + parseInt(mixed[2]) / parseInt(mixed[3]);
  const frac = s.match(/^(\d+)\/(\d+)$/);
  if (frac) return parseInt(frac[1]) / parseInt(frac[2]);
  const num = parseFloat(s);
  return isNaN(num) ? 0 : num;
}

function formatQuantity(n) {
  if (n === 0) return '';
  if (Number.isInteger(n)) return n.toLocaleString();
  return parseFloat(n.toFixed(2)).toLocaleString();
}

// ── Grocery store section categorization ──
const SECTIONS = [
  { key: 'produce', label: 'Produce' },
  { key: 'meat',    label: 'Meat & Seafood' },
  { key: 'dairy',   label: 'Dairy & Eggs' },
  { key: 'bakery',  label: 'Bakery' },
  { key: 'frozen',  label: 'Frozen' },
  { key: 'grains',  label: 'Grains, Rice & Pasta' },
  { key: 'canned',  label: 'Canned & Jarred' },
  { key: 'baking',  label: 'Baking' },
  { key: 'spices',  label: 'Spices & Seasonings' },
  { key: 'oils',    label: 'Oils & Condiments' },
  { key: 'nuts',         label: 'Nuts & Dried Fruit' },
  { key: 'supplements', label: 'Supplements' },
  { key: 'drinks',        label: 'Drinks' },
  { key: 'international', label: 'International Food' },
  { key: 'other',         label: 'Other' },
];

const SECTION_KEYWORDS = {
  produce: [
    'apple', 'apricot', 'arugula', 'artichoke', 'asparagus', 'avocado',
    'banana', 'basil', 'beet', 'bell pepper', 'berry', 'blackberry',
    'blackberries', 'blueberry', 'blueberries', 'bok choy', 'broccoli',
    'broccolini', 'brussels sprout', 'butternut', 'cabbage', 'cantaloupe',
    'carrot', 'cauliflower', 'celery', 'chard', 'cherry', 'cherries',
    'chive', 'cilantro', 'clementine', 'collard', 'corn', 'cranberry',
    'cranberries', 'cucumber', 'daikon', 'dill', 'eggplant', 'endive',
    'escarole', 'fennel', 'fig', 'fruit', 'garlic', 'ginger', 'grape',
    'grapefruit', 'green bean', 'green onion', 'habanero', 'herb',
    'honeydew', 'jalapeno', 'jicama', 'kale', 'kiwi', 'kohlrabi',
    'kumquat', 'leek', 'lemon', 'lettuce', 'lime', 'lychee', 'mango',
    'melon', 'mint', 'mushroom', 'nectarine', 'okra', 'onion', 'orange',
    'papaya', 'parsley', 'parsnip', 'passion fruit', 'pea', 'peach',
    'pear', 'pepper', 'persimmon', 'pineapple', 'plantain', 'plum',
    'poblano', 'pomegranate', 'potato', 'pumpkin', 'radicchio', 'radish',
    'raspberry', 'raspberries', 'rasberry', 'rasberries', 'rhubarb', 'romaine', 'rosemary', 'rutabaga',
    'sage', 'scallion', 'serrano', 'shallot', 'snap pea', 'snow pea',
    'spinach', 'spring mix', 'sprout', 'squash', 'starfruit', 'strawberry',
    'strawberries', 'sweet potato', 'tangerine', 'thyme', 'tomatillo',
    'tomato', 'turnip', 'vegetable', 'veggie', 'watermelon', 'watercress',
    'yam', 'zucchini', 'edamame', 'mixed greens', 'baby spinach',
    'red onion', 'yellow onion', 'white onion', 'red pepper', 'green pepper',
    'yellow pepper', 'jalapeno pepper', 'roma tomato', 'cherry tomato',
    'grape tomato', 'heirloom tomato', 'russet potato', 'yukon gold',
    'baby carrot', 'fresh herb', 'mixed berry', 'mixed berries',
    // Additional produce
    'acorn squash', 'spaghetti squash', 'delicata squash', 'kabocha',
    'chayote', 'jackfruit', 'dragon fruit', 'guava', 'tamarillo',
    'blood orange', 'mandarin', 'tangelo', 'ugli fruit', 'key lime',
    'meyer lemon', 'enoki', 'shiitake', 'portobello', 'cremini',
    'oyster mushroom', 'chanterelle', 'porcini', 'white mushroom',
    'baby bella', 'button mushroom', 'king trumpet',
    'napa cabbage', 'red cabbage', 'savoy cabbage', 'purple cabbage',
    'iceberg', 'butter lettuce', 'bibb lettuce', 'red leaf',
    'green leaf', 'frisee', 'mesclun', 'microgreen', 'power green',
    'baby kale', 'baby arugula', 'watercress', 'sorrel',
    'sugar snap', 'english pea', 'black eyed pea', 'split pea',
    'gold potato', 'red potato', 'fingerling', 'new potato', 'idaho',
    'vidalia', 'walla walla', 'pearl onion', 'cipollini',
    'anaheim', 'banana pepper', 'fresno', 'thai chili', 'scotch bonnet',
    'ghost pepper', 'hungarian wax', 'cubanelle', 'piquillo',
    'portabella', 'cremini mushroom',
    'baby corn', 'corn on the cob', 'ear of corn',
    'fresh basil', 'fresh cilantro', 'fresh parsley', 'fresh dill',
    'fresh mint', 'fresh thyme', 'fresh rosemary', 'fresh sage',
    'fresh oregano', 'fresh chive', 'fresh tarragon', 'fresh ginger',
    'whole garlic', 'garlic clove', 'minced garlic',
    'head of lettuce', 'bunch of', 'stalk',
    'lemon juice', 'lime juice', 'orange zest', 'lemon zest', 'lime zest',
  ],
  meat: [
    'beef', 'bison', 'chicken', 'duck', 'ground turkey', 'ham', 'lamb',
    'pork', 'prosciutto', 'salami', 'sausage', 'steak', 'turkey', 'veal',
    'venison', 'bacon', 'chorizo', 'pepperoni', 'meatball', 'meat',
    'ground beef', 'ground pork', 'ground chicken', 'chicken breast',
    'chicken thigh', 'chicken wing', 'chicken drumstick', 'chicken tender',
    'pork chop', 'pork loin', 'pork tenderloin', 'pork belly', 'ribs',
    'short rib', 'sirloin', 'ribeye', 'filet', 'flank steak', 'roast',
    'tenderloin', 'brisket', 'pastrami', 'deli meat', 'lunch meat',
    'hot dog', 'bratwurst', 'kielbasa', 'andouille', 'italian sausage',
    'breakfast sausage', 'turkey sausage', 'chicken sausage',
    'salmon', 'tuna', 'shrimp', 'prawn', 'cod', 'tilapia', 'halibut',
    'crab', 'lobster', 'scallop', 'clam', 'mussel', 'oyster', 'anchovy',
    'sardine', 'trout', 'catfish', 'mahi', 'swordfish', 'fish', 'bass',
    'snapper', 'grouper', 'haddock', 'perch', 'pike', 'walleye',
    'seafood', 'calamari', 'octopus', 'crawfish', 'crayfish',
    // Additional meat & seafood
    'salmon fillet', 'salmon filet', 'salmon steak', 'smoked salmon',
    'wild salmon', 'atlantic salmon', 'sockeye salmon', 'king salmon',
    'ahi tuna', 'tuna steak', 'yellowfin', 'albacore',
    'chicken leg', 'chicken quarter', 'whole chicken', 'rotisserie chicken',
    'chicken cutlet', 'chicken strip', 'chicken nugget', 'chicken patty',
    'bone-in chicken', 'boneless chicken', 'skinless chicken',
    'turkey breast', 'turkey leg', 'ground turkey breast', 'turkey burger',
    'turkey bacon', 'turkey deli', 'smoked turkey',
    'pork shoulder', 'pork butt', 'pork rib', 'pork roast', 'pulled pork',
    'baby back rib', 'spare rib', 'st louis rib', 'country rib',
    'new york strip', 't-bone', 'porterhouse', 'tri-tip', 'chuck roast',
    'eye of round', 'bottom round', 'top round', 'london broil',
    'skirt steak', 'hanger steak', 'flat iron', 'prime rib',
    'beef tenderloin', 'beef stew', 'stew meat', 'beef jerky',
    'corned beef', 'roast beef', 'ground bison',
    'rack of lamb', 'lamb chop', 'lamb shank', 'leg of lamb', 'ground lamb',
    'duck breast', 'duck leg', 'duck confit',
    'elk', 'rabbit', 'quail', 'cornish hen', 'game hen', 'goose', 'pheasant',
    'pancetta', 'guanciale', 'capicola', 'mortadella', 'sopressata',
    'canadian bacon', 'center cut bacon', 'thick cut bacon',
    'polish sausage', 'smoked sausage', 'link sausage', 'pork sausage',
    'linguica', 'merguez', 'boudin', 'blood sausage',
    'frankfurter', 'vienna sausage', 'liverwurst', 'bologna',
    'cod fillet', 'cod filet', 'cod loin', 'pacific cod', 'atlantic cod',
    'sea bass', 'striped bass', 'chilean sea bass', 'branzino',
    'sole', 'flounder', 'pollock', 'monkfish', 'arctic char',
    'barramundi', 'wahoo', 'opah', 'escolar', 'orange roughy',
    'canned tuna', 'canned salmon', 'smoked trout', 'lox', 'gravlax',
    'king crab', 'snow crab', 'dungeness', 'soft shell crab', 'crab cake',
    'crab leg', 'crab meat', 'imitation crab', 'surimi',
    'lobster tail', 'lobster claw', 'lobster meat',
    'shrimp cocktail', 'jumbo shrimp', 'tiger shrimp', 'rock shrimp',
    'bay scallop', 'sea scallop', 'diver scallop',
    'littleneck', 'cherrystone', 'manila clam', 'steamer clam',
    'black mussel', 'green lip mussel', 'pei mussel',
    'squid', 'cuttlefish', 'conch',
    'fish fillet', 'fish filet', 'fish stick', 'fish cake',
    'ground meat', 'meat loaf', 'meatloaf',
  ],
  dairy: [
    'butter', 'buttermilk', 'cheddar', 'cheese', 'colby', 'cottage cheese',
    'cream cheese', 'cream', 'crema', 'egg', 'feta', 'ghee', 'gouda',
    'gruyere', 'half and half', 'half-and-half', 'heavy cream',
    'heavy whipping', 'kefir', 'mascarpone', 'milk', 'monterey jack',
    'mozzarella', 'parmesan', 'pecorino', 'provolone', 'queso',
    'ricotta', 'sour cream', 'swiss', 'whipped cream', 'whipping cream',
    'yogurt', 'goat cheese', 'brie', 'camembert', 'havarti', 'muenster',
    'string cheese', 'american cheese', 'velveeta', 'neufchatel',
    'greek yogurt', 'plain yogurt', 'skyr', 'labneh',
    'whole milk', 'skim milk', '2% milk', '1% milk',
    'unsalted butter', 'salted butter', 'margarine',
    'egg white', 'egg yolk', 'liquid egg',
    // Additional dairy
    'sharp cheddar', 'mild cheddar', 'white cheddar', 'aged cheddar',
    'pepper jack', 'colby jack', 'cojack', 'manchego',
    'blue cheese', 'gorgonzola', 'roquefort', 'stilton',
    'fontina', 'asiago', 'romano', 'parmigiano', 'parm',
    'burrata', 'fresh mozzarella', 'buffalo mozzarella', 'low moisture mozzarella',
    'shredded cheese', 'sliced cheese', 'cheese blend', 'mexican blend',
    'italian blend', 'pizza cheese', 'nacho cheese',
    'cream cheese spread', 'whipped cream cheese', 'chive cream cheese',
    'crumbled feta', 'crumbled goat cheese', 'crumbled blue cheese',
    'queso fresco', 'cotija', 'oaxaca', 'paneer', 'halloumi',
    'emmental', 'jarlsberg', 'comte', 'raclette',
    'whole egg', 'large egg', 'medium egg', 'dozen egg', 'free range egg',
    'cage free egg', 'pasture raised egg', 'organic egg', 'brown egg',
    'vanilla yogurt', 'strawberry yogurt', 'blueberry yogurt',
    'coconut yogurt', 'dairy free yogurt',
    'half & half', 'light cream', 'table cream',
    'clotted cream', 'creme fraiche', 'double cream',
    'clarified butter', 'cultured butter', 'european butter',
    'plant butter', 'vegan butter', 'earth balance',
    'eggnog', 'custard',
  ],
  bakery: [
    'bagel', 'baguette', 'bread', 'brioche', 'bun', 'ciabatta',
    'cornbread', 'crouton', 'english muffin', 'flatbread', 'focaccia',
    'hamburger bun', 'hot dog bun', 'naan', 'pita', 'roll', 'sourdough',
    'tortilla', 'wrap', 'croissant', 'muffin', 'donut', 'doughnut',
    'danish', 'scone', 'biscuit', 'cornbread mix', 'dinner roll',
    'hoagie', 'sub roll', 'slider bun', 'rye bread', 'pumpernickel',
    'whole wheat bread', 'white bread', 'multigrain', 'flour tortilla',
    'corn tortilla', 'lavash', 'challah', 'texas toast',
    // Additional bakery
    'kaiser roll', 'pretzel bun', 'potato bun', 'onion roll',
    'whole wheat tortilla', 'spinach tortilla', 'low carb tortilla',
    'keto bread', 'gluten free bread', 'ezekiel bread',
    'raisin bread', 'cinnamon bread', 'banana bread', 'zucchini bread',
    'garlic bread', 'breadstick', 'bread bowl',
    'pita pocket', 'pita chip', 'naan bread',
    'pancake', 'waffle', 'french toast', 'crepe',
    'pie shell', 'tart shell', 'pizza dough', 'pizza crust',
    'cake', 'cupcake', 'cookie', 'brownie', 'pastry',
    'cinnamon roll', 'sticky bun', 'bear claw', 'eclair',
    'turnover', 'strudel', 'kolache',
  ],
  frozen: [
    'frozen', 'ice cream', 'popsicle', 'sorbet', 'gelato',
    'frozen waffle', 'frozen pizza', 'frozen fruit', 'frozen vegetable',
    // Additional frozen
    'frozen dinner', 'frozen entree', 'frozen meal', 'tv dinner',
    'frozen burrito', 'frozen dumpling', 'frozen pierogi',
    'frozen fry', 'frozen fries', 'tater tot', 'hash brown',
    'frozen corn', 'frozen pea', 'frozen broccoli', 'frozen spinach',
    'frozen berry', 'frozen mango', 'frozen banana',
    'frozen shrimp', 'frozen fish', 'frozen chicken',
    'ice pop', 'frozen yogurt', 'frozen bar',
    'frozen pie', 'frozen cake', 'frozen cookie dough',
  ],
  grains: [
    'barley', 'basmati', 'brown rice', 'buckwheat', 'bulgur', 'cereal',
    'couscous', 'farro', 'fusilli', 'granola', 'jasmine rice', 'linguine',
    'macaroni', 'noodle', 'oat', 'oatmeal', 'orzo', 'pasta', 'penne',
    'polenta', 'quinoa', 'ramen', 'rice', 'rigatoni', 'rotini',
    'spaghetti', 'udon', 'vermicelli', 'wild rice', 'white rice',
    'angel hair', 'bow tie', 'farfalle', 'lasagna', 'lasagne',
    'elbow macaroni', 'egg noodle', 'rice noodle', 'soba',
    'tortellini', 'ravioli', 'gnocchi', 'millet', 'amaranth',
    'cream of wheat', 'grits', 'instant oat', 'rolled oat',
    'steel cut oat', 'cracker', 'rice cake', 'popcorn',
    'pretzel', 'chip', 'tortilla chip',
    // Additional grains
    'arborio', 'calrose', 'sushi rice', 'sticky rice', 'forbidden rice',
    'black rice', 'red rice', 'long grain', 'short grain', 'minute rice',
    'instant rice', 'rice pilaf', 'rice a roni', 'spanish rice',
    'whole wheat pasta', 'chickpea pasta', 'lentil pasta', 'protein pasta',
    'gluten free pasta', 'ziti', 'cavatappi', 'orecchiette', 'bucatini',
    'ditalini', 'campanelle', 'gemelli', 'paccheri', 'pappardelle',
    'tagliatelle', 'fettuccine', 'fettucine', 'manicotti', 'cannelloni',
    'stuffed shell', 'pasta sheet', 'lasagna sheet', 'wonton noodle',
    'lo mein', 'chow mein', 'pad thai noodle', 'glass noodle',
    'bean thread', 'cellophane noodle', 'sweet potato noodle',
    'corn flake', 'bran flake', 'cheerio', 'frosted flake',
    'granola bar', 'oat bar', 'breakfast bar', 'fiber bar',
    'overnight oat', 'muesli', 'porridge',
    'pita chip', 'veggie chip', 'sweet potato chip', 'kettle chip',
    'goldfish', 'cheese cracker', 'wheat thin', 'ritz',
    'graham', 'animal cracker', 'saltine', 'oyster cracker',
    'microwave popcorn', 'kettle corn',
  ],
  canned: [
    'canned', 'tinned', 'tomato paste', 'tomato sauce', 'crushed tomato',
    'diced tomato', 'stewed tomato', 'san marzano', 'bean', 'chickpea',
    'lentil', 'black bean', 'kidney bean', 'pinto bean', 'white bean',
    'navy bean', 'garbanzo', 'coconut milk', 'coconut cream',
    'broth', 'stock', 'bouillon', 'condensed', 'evaporated milk',
    'artichoke heart', 'roasted pepper', 'pickle', 'caper',
    'sun-dried tomato', 'sundried tomato', 'chipotle in adobo',
    'marinara sauce', 'enchilada sauce', 'green chile', 'diced green',
    'cream of mushroom', 'cream of chicken', 'tomato soup',
    'olive', 'kalamata', 'jalapeno jar', 'pepperoncini',
    'bamboo shoot', 'water chestnut', 'hearts of palm',
    'refried bean', 'baked bean', 'chili bean',
    'chicken broth', 'beef broth', 'vegetable broth', 'bone broth',
    'pasta sauce', 'pizza sauce', 'alfredo sauce',
    // Additional canned & jarred
    'great northern bean', 'cannellini', 'lima bean', 'butter bean',
    'split pea', 'red lentil', 'green lentil', 'brown lentil',
    'french lentil', 'black lentil',
    'fire roasted tomato', 'whole peeled tomato', 'petite diced tomato',
    'tomato puree', 'tomato juice', 'v8', 'clam juice',
    'anchovy paste', 'fish paste', 'shrimp paste',
    'pumpkin puree', 'sweet potato puree',
    'applesauce', 'apple butter', 'cranberry sauce',
    'mandarin orange', 'canned pineapple', 'maraschino',
    'canned corn', 'cream corn', 'creamed corn',
    'canned pea', 'canned green bean', 'canned beet',
    'sauerkraut', 'pickled jalapeno', 'pickled onion', 'pickled ginger',
    'banana pepper ring', 'roasted red pepper',
    'stuffed olive', 'green olive', 'black olive', 'castelvetrano',
    'pimento', 'giardiniera', 'relish',
    'canned chicken', 'canned beef', 'spam', 'corned beef hash',
    'chili con carne', 'chili no bean', 'hormel',
    'condensed soup', 'progresso', 'campbells',
    'coconut cream', 'cream of celery',
    'taco sauce', 'verde sauce', 'mole sauce', 'adobo sauce',
    'teriyaki sauce', 'stir fry sauce', 'pad thai sauce',
    'gravy', 'brown gravy', 'turkey gravy', 'mushroom gravy',
    'bouillon cube', 'better than bouillon', 'demi glace',
  ],
  baking: [
    'flour', 'sugar', 'brown sugar', 'powdered sugar', 'confectioner',
    'baking soda', 'baking powder', 'yeast', 'cornstarch', 'corn starch',
    'cream of tartar', 'cocoa', 'chocolate chip', 'chocolate',
    'vanilla extract', 'almond extract', 'food coloring', 'sprinkles',
    'gelatin', 'pectin', 'molasses', 'corn syrup', 'shortening',
    'cake mix', 'brownie mix', 'pancake mix', 'bread crumb',
    'panko', 'graham cracker', 'coconut flour', 'almond flour',
    'tapioca starch', 'arrowroot', 'xanthan gum', 'meringue powder',
    'pie crust', 'puff pastry', 'phyllo', 'marshmallow',
    'sweetened condensed', 'evaporated', 'cream of coconut',
    'vanilla bean', 'extract', 'food color', 'icing',
    'whole wheat flour', 'self-rising flour', 'cake flour',
    'cornmeal', 'semolina',
    // Additional baking
    'bread flour', 'pastry flour', 'oat flour', 'rice flour',
    'cassava flour', 'teff flour', 'spelt flour', 'rye flour',
    'vital wheat gluten', 'potato starch', 'modified starch',
    'turbinado', 'demerara', 'cane sugar', 'coconut sugar',
    'monk fruit', 'stevia', 'erythritol', 'swerve', 'splenda',
    'truvia', 'equal', 'sweet n low', 'xylitol',
    'dark chocolate', 'milk chocolate', 'white chocolate',
    'baking chocolate', 'cocoa powder', 'dutch process', 'cacao',
    'chocolate bar', 'chocolate chip', 'mini chocolate chip',
    'butterscotch chip', 'peanut butter chip', 'white chocolate chip',
    'instant pudding', 'pudding mix', 'jello', 'gelatin sheet',
    'frosting', 'fondant', 'royal icing', 'writing gel',
    'muffin mix', 'biscuit mix', 'bisquick', 'jiffy',
    'active dry yeast', 'instant yeast', 'rapid rise yeast',
    'italian bread crumb', 'seasoned bread crumb', 'plain bread crumb',
    'oreo', 'nilla wafer', 'cookie crumb',
    'pie filling', 'cherry pie filling', 'apple pie filling',
    'canned frosting', 'whipped topping', 'cool whip',
    'unflavored gelatin', 'agar', 'agar agar',
    'parchment paper', 'cupcake liner', 'muffin liner',
  ],
  spices: [
    'allspice', 'anise', 'basil dried', 'bay leaf', 'black pepper',
    'cajun', 'cardamom', 'cayenne', 'chili flake', 'chili powder',
    'chinese five spice', 'cinnamon', 'clove', 'coriander', 'cumin',
    'curry', 'curry powder', 'dill weed', 'everything bagel', 'fennel seed',
    'garam masala', 'garlic powder', 'garlic salt', 'ginger powder',
    'italian seasoning', 'lemon pepper', 'marjoram', 'mustard powder',
    'mustard seed', 'nutmeg', 'onion powder', 'oregano', 'paprika',
    'pepper flake', 'red pepper flake', 'crushed red pepper',
    'rosemary dried', 'saffron', 'salt', 'sea salt', 'kosher salt',
    'seasoning', 'seasoned salt', 'sesame seed', 'smoked paprika',
    'star anise', 'sumac', 'tarragon', 'thyme dried', 'turmeric',
    'white pepper', 'spice', 'herb blend', 'za\'atar', 'tajin',
    'old bay', 'taco seasoning', 'ranch seasoning', 'adobo seasoning',
    'celery salt', 'celery seed', 'dried oregano', 'dried basil',
    'dried thyme', 'dried parsley', 'dried rosemary', 'poultry seasoning',
    'steak seasoning', 'montreal seasoning', 'chili lime',
    // Additional spices
    'ground ginger', 'ground cinnamon', 'ground cumin', 'ground coriander',
    'ground nutmeg', 'ground clove', 'ground allspice', 'ground cardamom',
    'ground mustard', 'ground turmeric', 'ground black pepper',
    'ground white pepper', 'ground cayenne', 'ground fennel',
    'ancho chili', 'chipotle powder', 'guajillo', 'pasilla',
    'chili de arbol', 'new mexico chili', 'korean chili',
    'five spice', 'herbes de provence', 'bouquet garni', 'fines herbes',
    'ras el hanout', 'berbere', 'jerk seasoning', 'creole seasoning',
    'blackening seasoning', 'lemon herb', 'garlic herb',
    'onion salt', 'garlic pepper', 'seasoning salt',
    'msg', 'accent seasoning', 'umami powder',
    'pink salt', 'himalayan salt', 'flaky salt', 'finishing salt',
    'black salt', 'smoked salt', 'truffle salt',
    'peppercorn', 'pink peppercorn', 'green peppercorn',
    'szechuan peppercorn', 'sichuan pepper',
    'nigella seed', 'caraway seed', 'ajwain', 'fenugreek',
    'dried chili', 'dried chile', 'whole spice', 'pickling spice',
    'pumpkin pie spice', 'apple pie spice', 'chai spice',
    'everything seasoning', 'furikake',
  ],
  oils: [
    'olive oil', 'canola oil', 'coconut oil', 'cooking spray', 'corn oil',
    'avocado oil', 'fish sauce', 'grapeseed oil', 'hot sauce', 'hoisin',
    'honey', 'jam', 'jelly', 'ketchup', 'maple syrup', 'marinara',
    'mayo', 'mayonnaise', 'mirin', 'miso', 'mustard', 'dijon',
    'yellow mustard', 'whole grain mustard', 'oyster sauce',
    'peanut butter', 'almond butter', 'sunflower butter', 'nutella',
    'preserves', 'ranch', 'relish', 'salad dressing', 'salsa',
    'sesame oil', 'soy sauce', 'sriracha', 'tahini', 'tamari',
    'teriyaki', 'vinegar', 'vegetable oil', 'oil', 'worcestershire',
    'bbq sauce', 'buffalo sauce', 'chili sauce', 'chimichurri',
    'pesto', 'tzatziki', 'hummus', 'guacamole', 'agave',
    'rice vinegar', 'balsamic', 'apple cider vinegar', 'red wine vinegar',
    'white wine vinegar', 'sherry vinegar', 'champagne vinegar',
    'extra virgin', 'evoo', 'spray oil', 'cooking oil',
    'steak sauce', 'a1', 'chutney', 'aioli', 'remoulade',
    'cocktail sauce', 'tartar sauce', 'duck sauce', 'plum sauce',
    'truffle oil', 'walnut oil', 'flaxseed oil',
    // Additional oils & condiments
    'peanut oil', 'safflower oil', 'sunflower oil', 'light olive oil',
    'toasted sesame oil', 'chili oil', 'garlic oil', 'infused oil',
    'ghee', 'lard', 'tallow', 'duck fat', 'bacon grease', 'schmaltz',
    'pam', 'nonstick spray', 'butter spray',
    'dijon mustard', 'spicy mustard', 'stone ground mustard', 'honey mustard',
    'kewpie', 'japanese mayo', 'duke mayo', 'hellmann',
    'sambal oelek', 'gochujang', 'chili garlic sauce', 'cholula',
    'tabasco', 'frank red hot', 'valentina', 'tapatio', 'crystal',
    'green tabasco', 'chipotle hot sauce', 'habanero sauce',
    'horseradish', 'prepared horseradish', 'horseradish sauce',
    'caesar dressing', 'italian dressing', 'ranch dressing',
    'thousand island', 'blue cheese dressing', 'french dressing',
    'vinaigrette', 'balsamic glaze', 'balsamic reduction',
    'pancake syrup', 'golden syrup', 'date syrup',
    'strawberry jam', 'grape jelly', 'orange marmalade', 'apricot jam',
    'cashew butter', 'hazelnut spread',
    'dipping sauce', 'wing sauce', 'garlic sauce', 'yum yum sauce',
    'marinara dip', 'queso dip', 'french onion dip',
    'liquid smoke', 'liquid amino', 'bragg',
    'white miso', 'red miso', 'miso paste',
    'anchovy paste', 'tomato concentrate',
  ],
  nuts: [
    'almond', 'brazil nut', 'cashew', 'chestnut', 'dried cranberry',
    'craisin', 'date', 'dried apricot', 'dried fig', 'dried fruit',
    'flax', 'hazelnut', 'hemp seed', 'macadamia', 'mixed nut',
    'pecan', 'pine nut', 'pistachio', 'poppy seed', 'pumpkin seed',
    'raisin', 'seed', 'sunflower seed', 'trail mix', 'walnut',
    'chia', 'coconut flake', 'shredded coconut',
    // Additional nuts & dried fruit
    'chia seed', 'flax seed', 'flaxseed', 'sesame', 'hemp heart',
    'golden raisin', 'sultana', 'currant', 'dried mango',
    'dried pineapple', 'dried papaya', 'dried cherry', 'dried blueberry',
    'dried banana', 'banana chip', 'apple chip', 'veggie crisp',
    'medjool date', 'deglet noor', 'pitted date',
    'slivered almond', 'sliced almond', 'whole almond', 'marcona',
    'roasted cashew', 'raw cashew', 'cashew piece',
    'chopped walnut', 'walnut half', 'walnut piece',
    'pecan half', 'chopped pecan', 'candied pecan',
    'roasted pistachio', 'shelled pistachio',
    'blanched almond', 'almond sliver',
    'raw nut', 'roasted nut', 'salted nut', 'unsalted nut',
    'nut mix', 'nut butter', 'seed mix', 'seed butter',
    'desiccated coconut', 'toasted coconut', 'coconut chip',
    'goji berry', 'acai', 'cacao nib', 'cocoa nib',
    'prune', 'dried plum',
  ],
  supplements: [
    'protein powder', 'protien powder', 'whey', 'creatine', 'collagen',
    'multivitamin', 'vitamin', 'fish oil', 'omega', 'probiotic',
    'prebiotic', 'magnesium supplement', 'zinc supplement', 'iron supplement',
    'calcium supplement', 'b12', 'vitamin d', 'vitamin c supplement',
    'electrolyte', 'bcaa', 'spirulina', 'chlorella', 'maca powder',
    'ashwagandha', 'turmeric supplement', 'supplement', 'david bar',
    // Additional supplements
    'casein', 'protein bar', 'protein shake', 'meal replacement',
    'collagen peptide', 'bone broth protein', 'pea protein', 'hemp protein',
    'soy protein', 'rice protein', 'egg white protein',
    'pre workout', 'post workout', 'intra workout',
    'greens powder', 'super greens', 'athletic greens', 'ag1',
    'fiber supplement', 'psyllium', 'metamucil',
    'melatonin', 'zinc', 'magnesium', 'iron',
    'biotin', 'folate', 'folic acid', 'coq10',
    'glucosamine', 'turmeric capsule', 'curcumin',
    'elderberry', 'echinacea', 'garlic supplement',
    'quest bar', 'rxbar', 'kind bar', 'clif bar', 'luna bar',
    'power bar', 'think thin', 'one bar', 'built bar',
    'premier protein', 'fairlife', 'muscle milk',
  ],
  drinks: [
    'juice', 'orange juice', 'apple juice', 'cranberry juice', 'lemonade',
    'coffee', 'tea', 'matcha', 'kombucha', 'soda', 'seltzer', 'sparkling water',
    'coconut water', 'almond milk', 'oat milk', 'soy milk', 'beer', 'wine',
    'whiskey', 'vodka', 'rum', 'tequila', 'gin', 'hard seltzer', 'cider',
    'smoothie', 'energy drink', 'gatorade', 'sports drink',
    // Additional drinks
    'cold brew', 'espresso', 'instant coffee', 'ground coffee', 'coffee bean',
    'k cup', 'coffee pod', 'decaf', 'french roast', 'colombian coffee',
    'green tea', 'black tea', 'herbal tea', 'chamomile', 'earl grey',
    'english breakfast', 'oolong', 'jasmine tea', 'chai', 'chai latte',
    'yerba mate', 'rooibos',
    'hot chocolate', 'hot cocoa', 'cocoa mix',
    'grape juice', 'grapefruit juice', 'tomato juice', 'pineapple juice',
    'prune juice', 'pomegranate juice', 'carrot juice', 'beet juice',
    'limeade', 'fruit punch', 'kool aid', 'tang', 'crystal light',
    'la croix', 'topo chico', 'perrier', 'pellegrino', 'mineral water',
    'club soda', 'tonic water', 'ginger ale', 'sprite', 'coke', 'pepsi',
    'dr pepper', 'root beer', 'cream soda', 'mountain dew',
    'diet soda', 'diet coke', 'zero sugar',
    'cashew milk', 'rice milk', 'hemp milk', 'flax milk', 'pea milk',
    'macadamia milk', 'banana milk', 'pistachio milk',
    'chocolate milk', 'strawberry milk',
    'protein shake', 'protein water',
    'white wine', 'red wine', 'rose wine', 'champagne', 'prosecco',
    'pinot noir', 'cabernet', 'merlot', 'chardonnay', 'sauvignon blanc',
    'bourbon', 'scotch', 'rye whiskey', 'irish whiskey',
    'mezcal', 'triple sec', 'cointreau', 'kahlua', 'baileys',
    'vermouth', 'aperol', 'campari', 'amaretto', 'limoncello',
    'ipa', 'lager', 'stout', 'porter', 'pale ale', 'wheat beer',
    'hard cider', 'hard kombucha', 'white claw', 'truly',
    'pedialyte', 'liquid iv', 'nuun', 'body armor', 'prime',
    'water bottle', 'spring water', 'distilled water', 'alkaline water',
  ],
  international: [
    'kimchi', 'gochujang', 'gochugaru', 'miso', 'nori', 'seaweed',
    'rice paper', 'wonton', 'dumpling', 'gyoza', 'tofu', 'tempeh',
    'sambal', 'curry paste', 'thai basil', 'lemongrass', 'galangal',
    'fish sauce', 'hoisin', 'hosin', 'oyster sauce', 'soba', 'udon',
    'ramen noodle', 'rice noodle', 'mirin', 'sake', 'wasabi',
    'harissa', 'tahini', 'za\'atar', 'sumac', 'pomegranate molasses',
    'tortilla chip', 'tostitos', 'salsa verde', 'chipotle', 'adobo',
    'plantain chip', 'coconut amino', 'tamarind', 'korma',
    // Additional international
    'dashi', 'bonito', 'kombu', 'wakame', 'hijiki', 'dulse',
    'furikake', 'shichimi', 'togarashi', 'ponzu',
    'mochi', 'red bean', 'azuki', 'matcha powder',
    'panko bread crumb', 'tempura batter',
    'spring roll wrapper', 'egg roll wrapper', 'wonton wrapper',
    'dumpling wrapper', 'bao bun', 'mantou',
    'soy bean', 'silken tofu', 'firm tofu', 'extra firm tofu',
    'smoked tofu', 'tofu skin', 'yuba',
    'tikka masala', 'vindaloo', 'madras', 'tandoori',
    'naan bread', 'papadum', 'roti', 'paratha', 'chapati',
    'basmati rice', 'jasmine rice', 'sticky rice',
    'chutney', 'raita', 'ghee',
    'pho', 'pho broth', 'sriracha', 'hoisin sauce',
    'red curry paste', 'green curry paste', 'yellow curry paste',
    'massaman', 'panang', 'tom yum', 'tom kha',
    'pad thai sauce', 'satay sauce', 'sweet chili sauce',
    'black bean sauce', 'char siu sauce', 'plum sauce',
    'five spice powder', 'shaoxing wine', 'rice wine',
    'szechuan sauce', 'xo sauce', 'doubanjiang', 'chili crisp',
    'lao gan ma', 'black vinegar', 'chinkiang',
    'peri peri', 'piri piri', 'berbere spice',
    'injera', 'teff', 'couscous',
    'sofrito', 'recaito', 'sazon', 'goya', 'mojo',
    'taco shell', 'tostada', 'empanada shell',
    'mole', 'achiote', 'annatto', 'epazote', 'mexican oregano',
    'queso fresco', 'cotija cheese', 'oaxaca cheese',
    'paneer', 'halloumi',
  ],
};

// Build a flat list of [keyword, section] pairs sorted longest-first so
// "tomato paste" matches canned before "tomato" matches produce, etc.
const ALL_KEYWORDS = Object.entries(SECTION_KEYWORDS)
  .flatMap(([section, keywords]) => keywords.map(kw => [kw, section]))
  .sort((a, b) => b[0].length - a[0].length);

// Common descriptors to strip before matching (e.g. "boneless skinless chicken breast" → "chicken breast")
const STRIP_DESCRIPTORS = /\b(organic|fresh|raw|cooked|chopped|diced|sliced|minced|crushed|grated|shredded|ground|whole|boneless|skinless|bone-in|skin-on|thick cut|thin cut|center cut|wild caught|farm raised|grass fed|pasture raised|free range|cage free|natural|pure|unbleached|bleached|enriched|fortified|low sodium|reduced sodium|no salt|unsalted|salted|sweetened|unsweetened|flavored|unflavored|plain|original|classic|regular|extra|jumbo|large|medium|small|mini|baby|young|mature|aged|smoked|cured|dried|dehydrated|freeze dried|roasted|toasted|grilled|baked|fried|sauteed|steamed|blanched|marinated|seasoned|breaded|stuffed|packed|loosely packed|firmly packed|heaping|level|rounded|approximately|about|roughly)\b/g;

// Valid section keys for DB override validation
const VALID_SECTIONS = new Set(SECTIONS.map(s => s.key));

function categorizeIngredient(name, dbSections) {
  // Normalize: lowercase, strip diacritics (jalapeño → jalapeno)
  const lower = name.toLowerCase().trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // If the ingredients DB has a valid section override for this ingredient, use it
  // (skip 'other' so keyword matching gets a chance to find a better category)
  if (dbSections) {
    const override = dbSections[lower];
    if (override && override !== 'other' && VALID_SECTIONS.has(override)) return override;
  }

  // "frozen X" always goes to frozen
  if (lower.startsWith('frozen ')) return 'frozen';

  // Normalize underscores to spaces (e.g. "salmon_raw" → "salmon raw")
  const normalized = lower.replace(/_/g, ' ');

  // Try matching with the full name first, then with descriptors stripped
  const variants = [normalized];
  if (normalized !== lower) variants.unshift(lower); // also try original
  const stripped = normalized.replace(STRIP_DESCRIPTORS, '').replace(/\s{2,}/g, ' ').trim();
  if (stripped && stripped !== normalized) variants.push(stripped);

  for (const variant of variants) {
    // Try all keywords longest-first; first match wins
    for (const [kw, section] of ALL_KEYWORDS) {
      const idx = variant.indexOf(kw);
      if (idx !== -1) {
        // Check word boundary before the match
        const before = idx === 0 || /[\s,(_-]/.test(variant[idx - 1]);
        // Check word boundary after the match, allowing common plural suffixes (s, es)
        const afterPos = idx + kw.length;
        const after = afterPos >= variant.length
          || /^(\(s\)|\(es\)|s|es)?(\s|,|\)|$|_|-)/i.test(variant.slice(afterPos));
        if (before && after) return section;
      }
    }
  }

  return 'other';
}

function groupBySection(items, dbSections) {
  const groups = {};
  for (const section of SECTIONS) {
    groups[section.key] = [];
  }
  for (const item of items) {
    const section = categorizeIngredient(item.ingredient, dbSections);
    groups[section].push(item);
  }
  // Sort items within each group alphabetically
  for (const key of Object.keys(groups)) {
    groups[key].sort((a, b) => a.ingredient.localeCompare(b.ingredient));
  }
  return groups;
}

// ── User-defined custom categories ──
// Default category list = the built-in store sections. Users can add their own,
// rename, delete, and reorder; saved on the user doc as `groceryCategories`.
// Per-item assignment lives in `groceryItemSections` ({ ingredientLower: catId }).
function defaultCategories() {
  return SECTIONS.map(s => ({ id: s.key, label: s.label }));
}
const genCatId = () => 'c_' + Math.random().toString(36).slice(2, 9);

// Resolve an item to a category id: explicit user assignment first (if that
// category still exists), then the keyword categorizer mapped onto a valid id,
// else 'other'.
function resolveItemCategory(name, itemSections, validIds) {
  const lower = name.toLowerCase().trim();
  const assigned = itemSections?.[lower];
  if (assigned && validIds.has(assigned)) return assigned;
  const auto = categorizeIngredient(name); // built-in key
  if (validIds.has(auto)) return auto;
  return 'other';
}

function groupByCategories(items, categories, itemSections) {
  const validIds = new Set(categories.map(c => c.id));
  const groups = {};
  for (const c of categories) groups[c.id] = [];
  if (!groups.other) groups.other = [];
  for (const item of items) {
    const id = resolveItemCategory(item.ingredient, itemSections, validIds);
    (groups[id] || groups.other).push(item);
  }
  for (const k of Object.keys(groups)) groups[k].sort((a, b) => a.ingredient.localeCompare(b.ingredient));
  return groups;
}

// Convert (qty, measurement) into grams when possible. Returns null if the unit
// can't be expressed in grams without knowing density (cups, tbsp, etc).
function toGrams(qty, measurement, ingredient) {
  if (!qty) return 0;
  const m = (measurement || '').toLowerCase().trim();
  const ing = (ingredient || '').toLowerCase().trim();
  // Per-ingredient count units win over the generic tables — otherwise
  // "2 sticks celery" would be priced as butter (WEIGHT_TO_G.stick = 113.4).
  const uw = unitWeightGrams(ingredientRowByName(ing), qty, m);
  if (uw != null) return uw;
  if (WEIGHT_TO_G[m] != null) return qty * WEIGHT_TO_G[m];
  const sg = SIZE_GRAMS[ing];
  if (sg) {
    if (sg[m] != null) return qty * sg[m];
    if (!m) return qty * sg.regular; // "2 avocados" with empty unit = 2 regular
  }
  return null;
}

function addToEntry(entry, scaledQty, ing, recipeTitle) {
  const grams = toGrams(scaledQty, ing.measurement, ing.ingredient);
  if (entry.grams != null && grams != null) {
    entry.grams += grams;
  } else if (entry.grams != null && grams == null) {
    // Existing entry is gram-normalized; this new instance isn't convertible.
    // Park the leftover so we don't silently merge incompatible units.
    if (!entry.unconverted) entry.unconverted = [];
    entry.unconverted.push({ quantity: scaledQty, measurement: ing.measurement || '' });
  } else {
    // Both null OR existing already null — fall back to plain numeric sum.
    entry.quantity += scaledQty;
    if (!entry.measurement && ing.measurement) entry.measurement = ing.measurement;
  }
  if (recipeTitle && !entry.recipes.includes(recipeTitle)) entry.recipes.push(recipeTitle);
}

function mergeIntoMap(map, ingredient, measurement, quantity) {
  const name = ingredient.toLowerCase().trim();
  if (!name) return;
  const qty = parseFraction(quantity);
  const grams = toGrams(qty, measurement, ingredient);
  if (map.has(name)) {
    addToEntry(map.get(name), qty, { ingredient, measurement, quantity }, null);
  } else {
    map.set(name, {
      ingredient: ingredient.trim(),
      measurement: measurement || '',
      quantity: qty,
      grams,
      recipes: [],
    });
  }
}

function buildShoppingList(recipes, weeklyServings = {}) {
  const map = new Map();
  for (const recipe of recipes) {
    const baseServings = parseInt(recipe.servings) || 1;
    const userServings = weeklyServings[recipe.id];
    // Only scale if user explicitly changed servings in This Week's Menu
    const scale = userServings != null ? userServings / baseServings : 1;
    for (const ing of recipe.ingredients) {
      const qty = parseFraction(ing.quantity);
      const scaledQty = qty * scale;
      const name = (ing.ingredient || '').toLowerCase().trim();
      if (!name) continue;
      if (map.has(name)) {
        addToEntry(map.get(name), scaledQty, ing, recipe.title);
      } else {
        map.set(name, {
          ingredient: ing.ingredient.trim(),
          measurement: ing.measurement || '',
          quantity: scaledQty,
          grams: toGrams(scaledQty, ing.measurement, ing.ingredient),
          recipes: [recipe.title],
        });
      }
    }
  }
  // Post-process: for entries with non-null grams, render in a canonical unit.
  // An ingredient you've taught a count unit for (unitWeights, e.g. "1 regular
  // stick of celery = 66.5 g") keeps its grams AND carries the count alongside,
  // so the line reads "133 grams (2 regular sticks) celery". Items with only
  // SIZE_GRAMS still collapse to "N regular"; everything else is grams.
  for (const entry of map.values()) {
    if (entry.grams == null) continue;
    const key = entry.ingredient.toLowerCase().trim();
    const uwEntry = defaultUnitWeight(ingredientRowByName(key));
    if (uwEntry?.grams > 0) {
      const count = Math.round((entry.grams / uwEntry.grams) * 10) / 10;
      entry.quantity = Math.round(entry.grams);
      entry.measurement = 'g';
      entry.unitCount = count;
      entry.unitLabel = pluralizeUnit(uwEntry.unit, count);
      continue;
    }
    const sg = SIZE_GRAMS[key];
    if (sg) {
      const pieces = entry.grams / sg.regular;
      // Show one decimal unless it's a clean integer
      entry.quantity = Math.round(pieces * 10) / 10;
      entry.measurement = 'regular';
    } else {
      entry.quantity = Math.round(entry.grams);
      entry.measurement = 'g';
    }
  }
  return map;
}

// Flatten the shopping list to {amount, unit, item, link} rows for the
// "Fill Cart" prompt generator. Mirrors the on-screen list: builds from
// recipes + extras, drops pantry/dismissed matches, and resolves each item's
// link (a custom localStorage link wins over an ingredient-DB/recipe link).
export function buildGroceryRows(recipes, weeklyServings = {}, extraItems = [], pantryNames = null, dismissedNames = null) {
  const map = buildShoppingList(recipes, weeklyServings);
  for (const e of extraItems) {
    mergeIntoMap(map, e.ingredient || '', e.measurement || '', e.quantity);
  }
  let rows = Array.from(map.values()).sort((a, b) => a.ingredient.localeCompare(b.ingredient));

  // Same fuzzy match as displayItems so pantry/hidden items are excluded.
  const wordMatch = (a, b) => {
    if (a === b) return true;
    const cleanA = a.replace(/\s*\(.*?\)\s*/g, '').trim();
    const cleanB = b.replace(/\s*\(.*?\)\s*/g, '').trim();
    if (cleanA === cleanB) return true;
    const re = (s) => new RegExp('\\b' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
    return re(cleanA).test(cleanB) || re(cleanB).test(cleanA);
  };
  rows = rows.filter(item => {
    const norm = item.ingredient.toLowerCase().trim();
    if (pantryNames) for (const pn of pantryNames) if (wordMatch(norm, pn)) return false;
    if (dismissedNames) for (const dn of dismissedNames) if (wordMatch(norm, dn)) return false;
    return true;
  });

  // Resolve links: custom (localStorage, synced with mobile) over DB/recipe.
  let customLinks = {};
  try { customLinks = JSON.parse(localStorage.getItem('sunday-shop-links') || '{}') || {}; } catch { /* ignore */ }
  const dbLinks = {};
  for (const row of (loadIngredients() || [])) {
    if (row.ingredient && row.link) dbLinks[row.ingredient.toLowerCase().trim()] = row.link;
  }
  for (const recipe of recipes) {
    for (const ing of (recipe.ingredients || [])) {
      if (ing.ingredient && ing.link) {
        const k = ing.ingredient.toLowerCase().trim();
        if (!dbLinks[k]) dbLinks[k] = ing.link;
      }
    }
  }

  return rows.map(item => {
    const key = item.ingredient.toLowerCase().trim();
    return {
      amount: formatQuantity(item.quantity) || '1',
      unit: item.measurement || '',
      item: item.ingredient,
      link: customLinks[key] || dbLinks[key] || '',
    };
  });
}

// Unit conversion tables
const VOLUME_TO_ML = { ml: 1, tsp: 4.93, tbsp: 14.79, 'fl oz': 29.57, cup: 236.59, pt: 473.18, qt: 946.35, gal: 3785.41, l: 1000 };
const VOLUME_UNITS = ['tsp', 'tbsp', 'fl oz', 'cup', 'pt', 'qt', 'gal', 'ml', 'l'];
const WEIGHT_UNITS = ['g', 'oz', 'lb', 'kg'];
const SIZE_UNITS = ['small', 'medium', 'large', 'piece', 'slice', 'whole', 'can'];

const UNIT_ALIASES = {
  teaspoon: 'tsp', teaspoons: 'tsp', tsp: 'tsp',
  tablespoon: 'tbsp', tablespoons: 'tbsp', tbsp: 'tbsp',
  'fluid ounce': 'fl oz', 'fl oz': 'fl oz',
  cup: 'cup', cups: 'cup',
  pint: 'pt', pints: 'pt', pt: 'pt',
  quart: 'qt', quarts: 'qt', qt: 'qt',
  gallon: 'gal', gallons: 'gal', gal: 'gal',
  milliliter: 'ml', milliliters: 'ml', ml: 'ml',
  liter: 'l', liters: 'l', l: 'l',
  gram: 'g', grams: 'g', g: 'g',
  milligram: 'mg', milligrams: 'mg', mg: 'mg',
  ounce: 'oz', ounces: 'oz', oz: 'oz',
  pound: 'lb', pounds: 'lb', lb: 'lb', lbs: 'lb',
  kilogram: 'kg', kilograms: 'kg', kg: 'kg',
};

function normalizeShopUnit(unit) {
  if (!unit) return '';
  return UNIT_ALIASES[unit.toLowerCase().trim()] || unit.toLowerCase().trim();
}

function getConversions(qty, measurement) {
  if (!measurement || !qty) return [];
  const num = parseQuantity(qty);
  if (isNaN(num) || num === 0) return [];
  const unit = normalizeShopUnit(measurement);
  const results = [];

  function fmtConvert(val, unit) {
    // Round grams to nearest 1; others to 2 decimal places
    const rounded = (unit === 'g' || unit === 'mg') ? Math.round(val) : parseFloat(val.toFixed(2));
    // Add comma for thousands
    const display = rounded.toLocaleString();
    return { qty: rounded, label: `${display} ${unit}` };
  }

  if (VOLUME_TO_ML[unit]) {
    const ml = num * VOLUME_TO_ML[unit];
    for (const target of VOLUME_UNITS) {
      if (target === unit) continue;
      const converted = ml / VOLUME_TO_ML[target];
      if (converted >= 0.01 && converted <= 100000) {
        const fmt = fmtConvert(converted, target);
        results.push({ qty: fmt.qty, unit: target, label: fmt.label, type: 'volume' });
      }
    }
  } else if (WEIGHT_TO_G[unit]) {
    const g = num * WEIGHT_TO_G[unit];
    for (const target of WEIGHT_UNITS) {
      if (target === unit) continue;
      const converted = g / WEIGHT_TO_G[target];
      if (converted >= 0.01 && converted <= 100000) {
        const fmt = fmtConvert(converted, target);
        results.push({ qty: fmt.qty, unit: target, label: fmt.label, type: 'weight' });
      }
    }
  }
  return results;
}

const CHECKED_KEY = 'sunday-shopping-checked';

// Canonical checked-item key = lowercased, trimmed ingredient name. The list
// is built one-row-per-ingredient, so the old `ingredient|||measurement` key
// was redundant. Normalizing (and stripping any legacy `|||measurement`
// suffix) lets the web and mobile apps share the same Firestore set.
function normalizeCheckedKey(k) {
  return String(k).split('|||')[0].toLowerCase().trim();
}

function loadCheckedItems() {
  try {
    const raw = localStorage.getItem(CHECKED_KEY);
    return raw ? new Set(JSON.parse(raw).map(normalizeCheckedKey)) : new Set();
  } catch { return new Set(); }
}

function saveCheckedItems(checkedSet, user) {
  const arr = [...checkedSet];
  localStorage.setItem(CHECKED_KEY, JSON.stringify(arr));
  if (user) {
    saveField(user.uid, 'shoppingChecked', arr);
  }
}

export function ShoppingList({ weeklyRecipes, weeklyServings = {}, extraItems = [], onClearExtras, onAddCustomItem, pantryNames, dismissedNames, onDismissItem, onRenameIngredient, user }) {
  // Custom, reorderable categories + per-item assignment (synced on the user
  // doc). Seeds from the built-in store sections + any legacy per-ingredient
  // `grocerySection` overrides, so existing setups carry over.
  const [categories, setCategories] = useState(defaultCategories);
  const [itemSections, setItemSections] = useState(() => {
    const db = loadIngredients() || [];
    const map = {};
    for (const row of db) {
      const section = (row.grocerySection || '').trim().toLowerCase();
      if (row.ingredient && section && section !== 'other' && VALID_SECTIONS.has(section)) {
        map[row.ingredient.toLowerCase().trim()] = section;
      }
    }
    return map;
  });
  const [manageCats, setManageCats] = useState(false);
  const [newCatLabel, setNewCatLabel] = useState('');
  const dragCatIdx = useRef(null);

  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    (async () => {
      try {
        const cats = await loadField(user.uid, 'groceryCategories');
        if (!cancelled && Array.isArray(cats) && cats.length) setCategories(cats);
        const assigns = await loadField(user.uid, 'groceryItemSections');
        if (!cancelled && assigns && typeof assigns === 'object') {
          setItemSections(prev => ({ ...prev, ...assigns }));
        }
      } catch { /* keep local/defaults */ }
    })();
    return () => { cancelled = true; };
  }, [user?.uid]);

  // Always render an 'Other' catch-all even if it isn't in the saved list.
  const renderCategories = useMemo(
    () => (categories.some(c => c.id === 'other') ? categories : [...categories, { id: 'other', label: 'Other' }]),
    [categories],
  );

  const persistCategories = useCallback((next) => {
    setCategories(next);
    if (user?.uid) saveField(user.uid, 'groceryCategories', next).catch(() => {});
  }, [user?.uid]);

  // Pin an item to a category (or back to 'Other', which clears the override
  // so the keyword categorizer takes over again). Persisted on the user doc as
  // `groceryItemSections` so the assignment sticks across sessions/devices.
  const assignItemCategory = useCallback((ingredient, catId) => {
    const lower = (ingredient || '').toLowerCase().trim();
    if (!lower) return;
    setItemSections(prev => {
      const next = { ...prev };
      if (!catId || catId === 'other') delete next[lower];
      else next[lower] = catId;
      if (user?.uid) saveField(user.uid, 'groceryItemSections', next).catch(() => {});
      return next;
    });
  }, [user?.uid]);

  function addCategory() {
    const label = newCatLabel.trim();
    if (!label) return;
    if (renderCategories.some(c => c.label.toLowerCase() === label.toLowerCase())) { setNewCatLabel(''); return; }
    // Insert new categories before the trailing 'Other'.
    const base = categories.filter(c => c.id !== 'other');
    const other = categories.find(c => c.id === 'other');
    persistCategories([...base, { id: genCatId(), label }, ...(other ? [other] : [])]);
    setNewCatLabel('');
  }
  function renameCategory(id, label) {
    persistCategories(categories.map(c => (c.id === id ? { ...c, label } : c)));
  }
  function deleteCategory(id) {
    if (id === 'other') return; // keep the catch-all
    persistCategories(categories.filter(c => c.id !== id));
  }
  function moveCategory(from, to) {
    if (to < 0 || to >= categories.length) return;
    const next = [...categories];
    const [m] = next.splice(from, 1);
    next.splice(to, 0, m);
    persistCategories(next);
  }

  const items = useMemo(() => {
    const map = buildShoppingList(weeklyRecipes, weeklyServings);
    for (const e of extraItems) {
      mergeIntoMap(map, e.ingredient || '', e.measurement || '', e.quantity);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.ingredient.localeCompare(b.ingredient)
    );
  }, [weeklyRecipes, weeklyServings, extraItems]);

  const displayItems = useMemo(() => {
    function wordMatch(a, b) {
      if (a === b) return true;
      // Strip parenthetical suffixes like "(dried)" for matching
      const cleanA = a.replace(/\s*\(.*?\)\s*/g, '').trim();
      const cleanB = b.replace(/\s*\(.*?\)\s*/g, '').trim();
      if (cleanA === cleanB) return true;
      // Check if one is a whole-word substring of the other
      const re = (s) => new RegExp('\\b' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
      return re(cleanA).test(cleanB) || re(cleanB).test(cleanA);
    }
    return items.filter(item => {
      const norm = item.ingredient.toLowerCase().trim();
      if (pantryNames) {
        for (const pn of pantryNames) {
          if (wordMatch(norm, pn)) return false;
        }
      }
      if (dismissedNames) {
        for (const dn of dismissedNames) {
          if (wordMatch(norm, dn)) return false;
        }
      }
      return true;
    });
  }, [items, pantryNames, dismissedNames]);

  const ingredientLinks = useMemo(() => {
    const db = loadIngredients() || [];
    const map = {};
    for (const row of db) {
      if (row.ingredient && row.link) {
        map[row.ingredient.toLowerCase().trim()] = row.link;
      }
    }
    // Also collect links from recipe ingredients
    for (const recipe of weeklyRecipes) {
      for (const ing of (recipe.ingredients || [])) {
        if (ing.ingredient && ing.link) {
          const key = ing.ingredient.toLowerCase().trim();
          if (!map[key]) map[key] = ing.link;
        }
      }
    }
    return map;
  }, [weeklyRecipes]);

  // Lowercased-name → full ingredient DB record, so clicking a shopping line
  // can surface everything the user tracks about it (nutrition/brand/serving).
  // Re-read on firestore-sync so a fresh mobile edit shows up without reload.
  const [ingDbVersion, setIngDbVersion] = useState(0);
  useEffect(() => {
    const bump = () => setIngDbVersion(v => v + 1);
    window.addEventListener('firestore-sync', bump);
    return () => window.removeEventListener('firestore-sync', bump);
  }, []);
  const ingredientRecords = useMemo(() => {
    const db = loadIngredients() || [];
    const map = {};
    for (const row of db) {
      if (row.ingredient) map[row.ingredient.toLowerCase().trim()] = row;
    }
    return map;
  }, [ingDbVersion]);

  const SHOP_LINKS_KEY = 'sunday-shop-links';
  const [customLinks, setCustomLinks] = useState(() => {
    try { return JSON.parse(localStorage.getItem(SHOP_LINKS_KEY) || '{}'); } catch { return {}; }
  });
  const [editingLink, setEditingLink] = useState(null); // ingredient key
  // Double-click item editor: pick its store section + edit its hyperlink.
  const [itemPopup, setItemPopup] = useState(null); // ingredient name or null
  const [popupCat, setPopupCat] = useState('other');
  const [popupLink, setPopupLink] = useState('');
  // Editable ingredient-DB fields for the open popup, whether the ingredient
  // already had a DB record, and which meals it appears in.
  const [popupFields, setPopupFields] = useState(null);
  const [popupRecExisted, setPopupRecExisted] = useState(false);
  const [popupMeals, setPopupMeals] = useState([]);
  // "Name in your meals": what the line is called in this week's recipes.
  const [popupName, setPopupName] = useState('');
  // The popup saves itself: each field when you leave it, everything on close.
  // This is what's stored right now, so a save writes only what changed.
  const popupSaved = useRef({ fields: {}, link: '' });
  // '' | 'saved' | why the last change couldn't be saved
  const [popupStatus, setPopupStatus] = useState('');

  // Re-read links when another device (e.g. the mobile app) updates the
  // synced `shopLinks` field, which lands in localStorage on sync.
  useEffect(() => {
    const handleSync = () => {
      try { setCustomLinks(JSON.parse(localStorage.getItem(SHOP_LINKS_KEY) || '{}')); } catch { /* ignore */ }
    };
    window.addEventListener('firestore-sync', handleSync);
    return () => window.removeEventListener('firestore-sync', handleSync);
  }, []);

  function saveCustomLink(ingredientKey, url) {
    setCustomLinks(prev => {
      const next = { ...prev, [ingredientKey]: url };
      localStorage.setItem(SHOP_LINKS_KEY, JSON.stringify(next));
      if (user) {
        import('../utils/firestoreSync').then(m => m.saveField(user.uid, 'shopLinks', next)).catch(() => {});
      }
      return next;
    });
    setEditingLink(null);
  }

  function openItemPopup(ingredient, currentCatId, meals) {
    setPopupMeals(Array.isArray(meals) ? meals : []);
    setPopupStatus('');
    showInPopup(ingredient, currentCatId, customLinks);
  }
  // Fill the popup with everything stored under a name.
  function showInPopup(ingredient, catId, links) {
    const ingKey = ingredient.toLowerCase().trim();
    // Read fresh rather than from ingredientRecords, which is a render behind
    // when a field was saved a moment ago.
    const rec = (loadIngredients() || []).find(r => (r.ingredient || '').toLowerCase().trim() === ingKey);
    // An unknown ingredient gets a blank template, so it can be created here.
    const fields = {};
    for (const fld of INGREDIENT_FIELDS) fields[fld.key] = rec ? (rec[fld.key] ?? '') : '';
    if (!rec) fields.ingredient = ingredient;
    const link = links[ingKey] || ingredientLinks[ingKey] || '';
    popupSaved.current = { fields, link };
    setItemPopup(ingredient);
    setPopupName(ingredient);
    setPopupCat(catId || 'other');
    setPopupLink(link);
    setPopupFields(fields);
    setPopupRecExisted(!!rec);
  }
  // Saves anything still being typed (Done, Enter and a click outside).
  function closeItemPopup() {
    savePopupFields();
    savePopupLink();
    const renamed = savePopupName();
    // Stay open to say why a new name didn't take.
    if (renamed !== false) setItemPopup(null);
  }
  function savePopupLink() {
    const link = (popupLink || '').trim();
    if (!itemPopup || link === popupSaved.current.link) return;
    popupSaved.current.link = link;
    saveCustomLink(itemPopup.toLowerCase().trim(), link);
    setPopupStatus('saved');
  }
  function savePopupCategory(catId) {
    setPopupCat(catId);
    assignItemCategory(itemPopup, catId);
    setPopupStatus('saved');
  }
  // Rename the line in this week's meals. Only once the name is finished (left,
  // Enter, or a suggestion tapped), never while typing: passing through "rice"
  // on the way to "rice vinegar" would fold this line into the real rice.
  // Returns false when the name couldn't be changed.
  function savePopupName(nameOverride) {
    if (!itemPopup || !onRenameIngredient) return true;
    const newName = (nameOverride ?? popupName ?? '').trim();
    if (!newName) { setPopupName(itemPopup); return true; }
    // Compared as typed, not lowercased: "Greek Yogurt" → "greek yogurt" is a
    // rename too. It just keeps the same row key, so nothing below has to move.
    if (newName === itemPopup.trim()) return true;
    if (!onRenameIngredient(itemPopup, newName)) {
      setPopupName(itemPopup);
      setPopupStatus("Couldn't rename: this isn't in one of your own meals this week.");
      return false;
    }
    const oldKey = itemPopup.toLowerCase().trim();
    const newKey = newName.toLowerCase();
    let catId = popupCat;
    let links = customLinks;
    if (newKey !== oldKey) {
      // The row is about to re-key to the new name, so its section pin and
      // link move with it — unless the new name is already a row with its own.
      const sections = { ...itemSections };
      const pin = sections[newKey] ?? sections[oldKey];
      delete sections[oldKey];
      if (pin) sections[newKey] = pin;
      setItemSections(sections);
      if (user?.uid) saveField(user.uid, 'groceryItemSections', sections).catch(() => {});
      catId = resolveItemCategory(newName, sections, new Set(renderCategories.map(c => c.id)));

      links = { ...customLinks };
      if (links[oldKey] && !links[newKey]) links[newKey] = links[oldKey];
      delete links[oldKey];
      setCustomLinks(links);
      localStorage.setItem(SHOP_LINKS_KEY, JSON.stringify(links));
      if (user) saveField(user.uid, 'shopLinks', links).catch(() => {});
    }
    showInPopup(newName, catId, links);
    setPopupStatus('saved');
    return true;
  }
  // Upsert the popup's changed fields into the shared ingredient DB (same path
  // the Ingredients page uses: localStorage + Firestore `ingredientsDb`).
  function savePopupFields() {
    if (!popupFields || !itemPopup) return;
    const changed = {};
    for (const { key } of INGREDIENT_FIELDS) {
      if ((popupFields[key] ?? '') !== (popupSaved.current.fields[key] ?? '')) changed[key] = popupFields[key] ?? '';
    }
    if (!Object.keys(changed).length) return;
    popupSaved.current.fields = popupFields;
    const nameKey = itemPopup.toLowerCase().trim();
    const db = loadIngredients() || [];
    const idx = db.findIndex(r => (r.ingredient || '').toLowerCase().trim() === nameKey);
    let updated;
    if (idx >= 0) {
      updated = db.map((r, i) => (i === idx ? { ...r, ...changed } : r));
    } else {
      // Don't create an empty row for a field typed and cleared again.
      if (!Object.values(changed).some(v => String(v).trim())) return;
      const record = {};
      for (const { key } of INGREDIENT_FIELDS) record[key] = popupFields[key] ?? '';
      record.ingredient = itemPopup.trim();
      updated = [...db, record];
    }
    saveIngredientsToFirestore(updated);
    setPopupRecExisted(true);
    setPopupStatus('saved');
    setIngDbVersion(v => v + 1); // refresh this component's lookup map
  }

  const [checked, setChecked] = useState(() => loadCheckedItems());

  // Re-hydrate checked state when Firestore sync happens (cross-browser)
  // Debounce to avoid overwriting with stale data during rapid toggles
  const lastLocalSaveRef = useRef(0);
  const origSaveCheckedItems = useRef(saveCheckedItems);

  function toggleItem(key) {
    lastLocalSaveRef.current = Date.now();
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      saveCheckedItems(next, user);
      return next;
    });
  }

  useEffect(() => {
    const handleSync = () => {
      // Skip if we saved locally in the last 3 seconds (avoid overwrite from stale Firestore)
      if (Date.now() - lastLocalSaveRef.current < 3000) return;
      setChecked(loadCheckedItems());
    };
    window.addEventListener('firestore-sync', handleSync);
    return () => window.removeEventListener('firestore-sync', handleSync);
  }, []);

  const [unitOverrides, setUnitOverrides] = useState({}); // { ingredientKey: targetUnit }
  const [convertPopup, setConvertPopup] = useState(null); // ingredientKey or null
  const [adding, setAdding] = useState(false);
  const [newItem, setNewItem] = useState('');

  // Build autocomplete suggestions from ingredient DB + recipe ingredients
  const ingredientSuggestions = useMemo(() => {
    const names = new Set();
    const db = loadIngredients() || [];
    for (const row of db) {
      if (row.ingredient) names.add(row.ingredient.trim());
    }
    for (const recipe of weeklyRecipes) {
      for (const ing of (recipe.ingredients || [])) {
        if (ing.ingredient) names.add(ing.ingredient.trim());
      }
    }
    return [...names].sort();
  }, [weeklyRecipes]);
  const [showMeals, setShowMeals] = useState(false);

  // toggleItem defined above with debounce protection

  function handleAddSubmit() {
    const name = newItem.trim();
    if (!name || !onAddCustomItem) return;
    onAddCustomItem({ ingredient: name, quantity: '', measurement: '' });
    setNewItem('');
  }

  return (
    <div className={styles.panel}>
      <div className={styles.headingRow}>
        <h2 className={styles.heading}>Shopping List</h2>
        <div className={styles.headingActions}>
          {weeklyRecipes.length > 0 && (
            <button
              className={`${styles.mealsToggle}${showMeals ? ` ${styles.mealsToggleActive}` : ''}`}
              onClick={() => setShowMeals(v => !v)}
            >
              {showMeals ? 'Hide Meals' : 'Show Meals'}
            </button>
          )}
          {onAddCustomItem && !adding && (
            <button className={styles.addToggle} onClick={() => setAdding(true)}>+ Add item</button>
          )}
          {onClearExtras && extraItems.length > 0 && (
            <button className={styles.clearBtn} onClick={onClearExtras}>
              {extraItems.length} Grocery Staples Added
            </button>
          )}
        </div>
      </div>
      {adding && onAddCustomItem && (
        <div className={styles.addRow} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setAdding(false); setNewItem(''); } }}>
          <div className={styles.addInputWrap}>
            <input
              className={styles.addInput}
              type="text"
              placeholder="Item name"
              value={newItem}
              onChange={e => setNewItem(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleAddSubmit();
                if (e.key === 'Escape') { setAdding(false); setNewItem(''); }
              }}
              autoFocus
            />
            {newItem.trim().length >= 1 && (() => {
              const q = newItem.trim().toLowerCase();
              const matches = ingredientSuggestions.filter(n => n.toLowerCase().startsWith(q)).slice(0, 10);
              // Also include contains-matches after starts-with
              const containsMatches = ingredientSuggestions.filter(n => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q)).slice(0, 5);
              const all = [...matches, ...containsMatches];
              if (all.length === 0) return null;
              return (
                <div className={styles.addSuggestions}>
                  {all.map(n => (
                    <button key={n} className={styles.addSuggestionItem} onMouseDown={e => {
                      e.preventDefault();
                      setNewItem(n);
                      if (onAddCustomItem) {
                        onAddCustomItem({ ingredient: n, quantity: '', measurement: '' });
                        setNewItem('');
                      }
                    }}>
                      {n}
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
          <button className={styles.addBtn} onClick={handleAddSubmit}>Add</button>
          <button className={styles.addBtn} onClick={() => { setAdding(false); setNewItem(''); }}>Cancel</button>
        </div>
      )}
      {/* Customize sections toggle + manage panel */}
      <div className={styles.customizeBar}>
        <button
          type="button"
          className={styles.customizeToggle}
          onClick={() => setManageCats(v => !v)}
        >
          {manageCats ? '✓ Done' : '⚙ Shopping order'}
        </button>
      </div>
      {manageCats && (
        <div className={styles.managePanel}>
          <p className={styles.managePanelHint}>
            Set the order sections appear on your list, top to bottom (e.g. put Produce second). Drag the ⠿ handle or use ↑↓ to reorder. Rename inline, or add and delete your own. “Other” stays as a catch-all.
          </p>
          {categories.map((c, idx) => (
            <div
              key={c.id}
              className={styles.manageRow}
              draggable
              onDragStart={() => { dragCatIdx.current = idx; }}
              onDragOver={e => e.preventDefault()}
              onDrop={() => { if (dragCatIdx.current != null && dragCatIdx.current !== idx) moveCategory(dragCatIdx.current, idx); dragCatIdx.current = null; }}
            >
              <span className={styles.dragHandle} title="Drag to reorder">⠿</span>
              <input
                className={styles.manageInput}
                value={c.label}
                onChange={e => renameCategory(c.id, e.target.value)}
              />
              <button type="button" className={styles.manageArrow} onClick={() => moveCategory(idx, idx - 1)} disabled={idx === 0} title="Move up">↑</button>
              <button type="button" className={styles.manageArrow} onClick={() => moveCategory(idx, idx + 1)} disabled={idx === categories.length - 1} title="Move down">↓</button>
              {c.id !== 'other' ? (
                <button type="button" className={styles.manageDelete} onClick={() => deleteCategory(c.id)} title="Delete category">×</button>
              ) : <span className={styles.manageArrow} />}
            </div>
          ))}
          <div className={styles.manageAddRow}>
            <input
              className={styles.manageInput}
              placeholder="New category (e.g. Costco run)"
              value={newCatLabel}
              onChange={e => setNewCatLabel(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCategory(); } }}
            />
            <button type="button" className={styles.addBtn} onClick={addCategory}>Add</button>
          </div>
        </div>
      )}
      {displayItems.length === 0 && (
        <p className={styles.emptyMsg}>
          {weeklyRecipes.length > 0
            ? 'Shopping list is empty — add meals to populate'
            : 'This list is empty — use “+ Add item” to add things'}
        </p>
      )}
      {displayItems.length > 0 && (() => {
        const colCount = 5 + (showMeals ? 1 : 0) + (onDismissItem ? 1 : 0);
        const grouped = groupByCategories(displayItems, renderCategories, itemSections);
        return (
          <table className={styles.table}>
            <colgroup>
              <col className={styles.colCheck} />
              <col className={styles.colQty} />
              <col className={styles.colMeas} />
              <col />
              <col className={styles.colLink} />
              {showMeals && <col className={styles.colMeals} />}
              {onDismissItem && <col className={styles.colDismiss} />}
            </colgroup>
            <tbody>
              {renderCategories.map(section => {
                const sectionItems = grouped[section.id];
                if (!sectionItems || sectionItems.length === 0) return null;
                return [
                  <tr key={`h-${section.id}`} className={styles.sectionHeaderRow}>
                    <td colSpan={colCount} className={styles.sectionHeading}>
                      {section.label}
                    </td>
                  </tr>,
                  ...sectionItems.map((item, i) => {
                    const key = item.ingredient.toLowerCase().trim();
                    const done = checked.has(key);
                    const ingKey = item.ingredient.toLowerCase().trim();
                    const link = customLinks[ingKey] || ingredientLinks[ingKey];
                    const isEditingThis = editingLink === ingKey;
                    return (
                      <tr
                        key={`${section.id}-${i}`}
                        className={done ? styles.checkedRow : ''}
                        onClick={() => toggleItem(key)}
                        title="Click to cross off · click the name to edit"
                        style={{ cursor: 'pointer' }}
                      >
                        <td className={styles.checkCell}>
                          <input
                            type="checkbox"
                            className={styles.checkbox}
                            checked={done}
                            onChange={() => toggleItem(key)}
                            onClick={e => e.stopPropagation()}
                          />
                        </td>
                        {(() => {
                          const override = unitOverrides[ingKey];
                          const conversions = getConversions(item.quantity, item.measurement);
                          const hasConversions = conversions.length > 0;
                          let displayQty = item.quantity;
                          const UNIT_FULL = {
                            tbsp: 'tablespoon', tbs: 'tablespoon', tablespoon: 'tablespoon', tablespoons: 'tablespoons',
                            tsp: 'teaspoon', teaspoon: 'teaspoon', teaspoons: 'teaspoons',
                            oz: 'ounce', ounce: 'ounce', ounces: 'ounces',
                            lb: 'pound', lbs: 'pound', pound: 'pound', pounds: 'pounds',
                            g: 'gram', gram: 'gram', grams: 'grams',
                            kg: 'kilogram', kilogram: 'kilogram', kilograms: 'kilograms',
                            ml: 'milliliter', milliliter: 'milliliter', milliliters: 'milliliters',
                            l: 'liter', liter: 'liter', liters: 'liters',
                            'fl oz': 'fluid ounce', 'fluid ounce': 'fluid ounce', 'fluid ounces': 'fluid ounces',
                            cup: 'cup', cups: 'cups',
                            pt: 'pint', pint: 'pint', pints: 'pints',
                            qt: 'quart', quart: 'quart', quarts: 'quarts',
                            gal: 'gallon', gallon: 'gallon', gallons: 'gallons',
                            can: 'can', cans: 'cans',
                            clove: 'clove', cloves: 'cloves',
                            slice: 'slice', slices: 'slices',
                            piece: 'piece', pieces: 'pieces',
                            stalk: 'stalk', stalks: 'stalks',
                            head: 'head', heads: 'heads',
                            bunch: 'bunch', bunches: 'bunches',
                            sprig: 'sprig', sprigs: 'sprigs',
                            pinch: 'pinch', dash: 'dash',
                            stick: 'stick', sticks: 'sticks',
                            pkg: 'package', package: 'package', packages: 'packages',
                            small: 'small', medium: 'medium', large: 'large',
                            handful: 'handful', handfuls: 'handfuls',
                          };
                          const rawUnit = (item.measurement || '').toLowerCase().replace(/\.$/, '');
                          const qty = parseQuantity(item.quantity) || 0;
                          let fullUnit = UNIT_FULL[rawUnit] || item.measurement;
                          // Pluralize if qty > 1 and the unit is a singular noun.
                          // Skipped for size words (a size is an adjective — "2
                          // regulars" reads as nonsense) and for text that already
                          // carries its own plurality, e.g. "stick(s)" → "stick(s)s".
                          if (qty > 1 && fullUnit
                            && !isAlreadyPlural(fullUnit)
                            && !UNIT_SIZES.includes((fullUnit || '').toLowerCase())
                            && fullUnit !== 'dash' && fullUnit !== 'pinch') {
                            fullUnit = fullUnit + 's';
                          }
                          let displayUnit = fullUnit;

                          if (override && override.unit) {
                            displayQty = override.qty;
                            displayUnit = override.unit;
                          } else if (override) {
                            const match = conversions.find(c => c.unit === override);
                            if (match) { displayQty = match.qty; displayUnit = match.unit; }
                          }

                          return (
                            <>
                              <td className={styles.qtyCell}>{formatQuantity(displayQty)}</td>
                              <td
                                className={styles.measCell}
                                onClick={e => { e.stopPropagation(); setConvertPopup(convertPopup === ingKey ? null : ingKey); }}
                                onMouseLeave={() => { if (convertPopup === ingKey) setConvertPopup(null); }}
                                style={{ cursor: 'pointer', textDecoration: 'underline', textDecorationStyle: 'dotted', position: 'relative' }}
                              >
                                {displayUnit || '—'}
                                {/* "133 grams (2 regular sticks) celery" — the count
                                    comes from a size taught on a recipe row. Hidden
                                    when the row is already displayed in that unit. */}
                                {item.unitCount != null
                                  && normalizeUnitName(displayUnit) !== normalizeUnitName(item.unitLabel) && (
                                  <span className={styles.unitCountNote}>
                                    {' '}({formatQuantity(item.unitCount)} {item.unitLabel})
                                  </span>
                                )}
                                {convertPopup === ingKey && (
                                  <div className={styles.convertDropdown} onClick={e => e.stopPropagation()}>
                                    <div className={styles.convertTitle}>Convert to:</div>
                                    <button
                                      className={`${styles.convertOption} ${!override ? styles.convertOptionActive : ''}`}
                                      onClick={() => { setUnitOverrides(prev => { const n = { ...prev }; delete n[ingKey]; return n; }); setConvertPopup(null); }}
                                    >
                                      {formatQuantity(item.quantity)} {item.measurement || '(none)'} (original)
                                    </button>
                                    {hasConversions && conversions.map(c => (
                                      <button
                                        key={c.unit}
                                        className={`${styles.convertOption} ${(typeof override === 'string' && override === c.unit) ? styles.convertOptionActive : ''}`}
                                        onClick={() => { setUnitOverrides(prev => ({ ...prev, [ingKey]: c.unit })); setConvertPopup(null); }}
                                      >
                                        {c.label}
                                      </button>
                                    ))}
                                    {!hasConversions && (() => {
                                      const srcUnit = normalizeShopUnit(item.measurement);
                                      const isWeight = !!WEIGHT_TO_G[srcUnit];
                                      const isVolume = !!VOLUME_TO_ML[srcUnit];
                                      if (!isWeight && !isVolume) {
                                        return <div className={styles.convertNoAvail}>Conversion not available for {item.measurement || 'this unit'}</div>;
                                      }
                                      const num = parseQuantity(item.quantity) || 0;
                                      function calcConvert(targetUnit) {
                                        if (isWeight && WEIGHT_TO_G[targetUnit]) {
                                          return parseFloat((num * WEIGHT_TO_G[srcUnit] / WEIGHT_TO_G[targetUnit]).toFixed(2));
                                        }
                                        if (isVolume && VOLUME_TO_ML[targetUnit]) {
                                          return parseFloat((num * VOLUME_TO_ML[srcUnit] / VOLUME_TO_ML[targetUnit]).toFixed(2));
                                        }
                                        return null;
                                      }
                                      return <>
                                        {isVolume && <>
                                          <div className={styles.convertTitle}>Volume</div>
                                          {VOLUME_UNITS.filter(u => u !== srcUnit).map(u => {
                                            const qty = calcConvert(u);
                                            if (qty === null) return null;
                                            return <button key={u} className={styles.convertOption} onClick={() => { setUnitOverrides(prev => ({ ...prev, [ingKey]: { unit: u, qty } })); setConvertPopup(null); }}>{qty} {u}</button>;
                                          })}
                                        </>}
                                        {isWeight && <>
                                          <div className={styles.convertTitle}>Weight</div>
                                          {WEIGHT_UNITS.filter(u => u !== srcUnit).map(u => {
                                            const qty = calcConvert(u);
                                            if (qty === null) return null;
                                            return <button key={u} className={styles.convertOption} onClick={() => { setUnitOverrides(prev => ({ ...prev, [ingKey]: { unit: u, qty } })); setConvertPopup(null); }}>{qty} {u}</button>;
                                          })}
                                        </>}
                                      </>;
                                    })()}
                                  </div>
                                )}
                              </td>
                            </>
                          );
                        })()}
                        <td>
                          {/* Row click crosses the item off; the name is the one
                              spot that instead opens the item editor. */}
                          <span
                            onClick={e => { e.stopPropagation(); openItemPopup(item.ingredient, section.id, item.recipes); }}
                            style={{ cursor: 'pointer' }}
                            title="Click to edit this item"
                          >
                            {item.ingredient}
                          </span>
                        </td>
                        <td className={styles.linkCol} onClick={e => e.stopPropagation()}>
                          {link ? (
                            <>
                              <a href={link.startsWith('http') ? link : `https://${link}`} target="_blank" rel="noopener noreferrer" className={styles.searchLink}>Link</a>
                              <button className={styles.editLinkBtn} onClick={() => setEditingLink(ingKey)}>&#x270E;</button>
                            </>
                          ) : (
                            <button className={styles.addLinkBtn} onClick={() => setEditingLink(ingKey)}>+</button>
                          )}
                          {isEditingThis && (
                            <div className={styles.linkPopup}>
                              <div className={styles.linkPopupContent}>
                                <span className={styles.linkPopupLabel}>Link for {item.ingredient}</span>
                                <input className={styles.linkPopupInput} type="url" defaultValue={link || ''} autoFocus placeholder="https://..." onKeyDown={e => { if (e.key === 'Enter') saveCustomLink(ingKey, e.target.value.trim()); if (e.key === 'Escape') setEditingLink(null); }} />
                                <div className={styles.linkPopupBtns}>
                                  <button className={styles.linkPopupCancel} onClick={() => setEditingLink(null)}>Cancel</button>
                                  <button className={styles.linkPopupSave} onClick={e => { const input = e.target.closest(`.${styles.linkPopupContent}`).querySelector('input'); saveCustomLink(ingKey, input.value.trim()); }}>Save</button>
                                </div>
                              </div>
                            </div>
                          )}
                        </td>
                        {showMeals && (
                          <td className={styles.mealsCell}>
                            {(item.recipes || []).join(', ')}
                          </td>
                        )}
                        {onDismissItem && (
                          <td className={styles.dismissCell}>
                            <button
                              className={styles.dismissBtn}
                              onClick={e => { e.stopPropagation(); onDismissItem(item.ingredient, item.recipes || []); }}
                              title="Remove from list"
                            >
                              &times;
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  }),
                ];
              })}
            </tbody>
          </table>
        );
      })()}

      {itemPopup && (
        <div
          onClick={closeItemPopup}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#fff', borderRadius: 12, padding: '1.1rem 1.25rem',
              width: 'min(94vw, 420px)', maxHeight: '85vh', overflowY: 'auto',
              boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
            }}
          >
            <h3 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 700 }}>{itemPopup}</h3>

            {/* A grocery staple isn't in a meal, so there's no line to rename. */}
            {onRenameIngredient && popupMeals.length > 0 && (() => {
              // Same KIND of ingredient only — "rice" offers brown / jasmine /
              // white rice, not rice vinegar (see suggestIngredientNames).
              const suggestions = suggestIngredientNames(itemPopup, Object.values(ingredientRecords).map(r => r.ingredient))
                .filter(x => x.toLowerCase() !== popupName.trim().toLowerCase());
              return (
                <div style={{ margin: '0 0 0.85rem' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#555', marginBottom: '0.25rem' }}>Name in your meals</label>
                  <input
                    value={popupName}
                    onChange={e => setPopupName(e.target.value)}
                    // Switching to another window blurs too, but leaves this the
                    // active element: the name isn't finished yet.
                    onBlur={e => { if (document.activeElement !== e.target) savePopupName(); }}
                    onKeyDown={e => { if (e.key === 'Enter') closeItemPopup(); if (e.key === 'Escape') setItemPopup(null); }}
                    style={{ width: '100%', padding: '0.5rem', borderRadius: 8, border: '1px solid #ccc', fontSize: '0.9rem', boxSizing: 'border-box' }}
                  />
                  {suggestions.length > 0 && (
                    <div style={{ marginTop: '0.4rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.3rem' }}>
                      <span style={{ fontSize: '0.75rem', color: '#888', fontWeight: 600 }}>Suggested:</span>
                      {suggestions.map(sug => (
                        <button
                          key={sug}
                          type="button"
                          // Keep focus in the name field, so tapping this doesn't
                          // first save the half-typed name.
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => { savePopupFields(); savePopupLink(); if (savePopupName(sug)) setItemPopup(null); }}
                          title="Rename to this"
                          style={{ padding: '0.25rem 0.65rem', borderRadius: 999, border: '1px solid #c7d0f5', background: '#eef1ff', color: '#3b4b8a', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}
                        >
                          {sug}
                        </button>
                      ))}
                    </div>
                  )}
                  <p style={{ margin: '0.4rem 0 0', fontSize: '0.75rem', color: '#888', lineHeight: 1.4 }}>
                    Renames this ingredient in this week's meals.
                  </p>
                </div>
              );
            })()}

            {popupMeals.length > 0 && (
              <div style={{ margin: '0 0 0.85rem' }}>
                <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#999', fontWeight: 700, margin: '0 0 0.35rem' }}>
                  In {popupMeals.length === 1 ? 'meal' : 'meals'}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                  {popupMeals.map((m, mi) => (
                    <span key={mi} style={{ padding: '0.2rem 0.55rem', borderRadius: 999, background: '#eef1ff', color: '#3b4b8a', fontSize: '0.78rem', fontWeight: 600 }}>{m}</span>
                  ))}
                </div>
              </div>
            )}

            {(() => {
              const f = popupFields || {};
              const setF = (k, v) => setPopupFields(prev => ({ ...(prev || {}), [k]: v }));
              const inputStyle = { width: '100%', padding: '0.4rem', borderRadius: 6, border: '1px solid #ccc', fontSize: '0.85rem', boxSizing: 'border-box' };
              const labelStyle = { display: 'block', fontSize: '0.72rem', fontWeight: 600, color: '#777', marginBottom: '0.15rem' };
              return (
                <div style={{ margin: '0 0 0.2rem' }} onBlur={savePopupFields}>
                  {!popupRecExisted && (
                    <p style={{ margin: '0 0 0.7rem', fontSize: '0.8rem', color: '#888', lineHeight: 1.4 }}>
                      Not in your ingredient database yet — fill in any detail below to add it.
                    </p>
                  )}
                  <div style={{ marginBottom: '0.6rem' }}>
                    <label style={labelStyle}>Brand</label>
                    <input style={inputStyle} value={f.brand || ''} onChange={e => setF('brand', e.target.value)} placeholder="e.g. Chobani" />
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>Serving (g)</label>
                      <input style={inputStyle} value={f.grams || ''} onChange={e => setF('grams', e.target.value)} inputMode="decimal" />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>Measurement</label>
                      <input style={inputStyle} value={f.measurement || ''} onChange={e => setF('measurement', e.target.value)} placeholder="cup, oz, piece" />
                    </div>
                  </div>
                  <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#999', fontWeight: 700, margin: '0 0 0.4rem' }}>Nutrition (per serving)</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem 0.7rem', marginBottom: '0.75rem' }}>
                    {POPUP_NUTRITION_KEYS.map(k => (
                      <div key={k}>
                        <label style={labelStyle}>{FIELD_LABEL[k] || k}</label>
                        <input style={inputStyle} value={f[k] || ''} onChange={e => setF(k, e.target.value)} inputMode="decimal" />
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.6rem' }}>
                    <div style={{ flex: 1 }}>
                      <label style={labelStyle}>Storage</label>
                      <input style={inputStyle} value={f.storage || ''} onChange={e => setF('storage', e.target.value)} />
                    </div>
                    <div style={{ width: 68 }}>
                      <label style={labelStyle}>Min days</label>
                      <input style={inputStyle} value={f.minShelf || ''} onChange={e => setF('minShelf', e.target.value)} inputMode="numeric" />
                    </div>
                    <div style={{ width: 68 }}>
                      <label style={labelStyle}>Max days</label>
                      <input style={inputStyle} value={f.maxShelf || ''} onChange={e => setF('maxShelf', e.target.value)} inputMode="numeric" />
                    </div>
                  </div>
                  <div style={{ marginBottom: '0.6rem' }}>
                    <label style={labelStyle}>Processed?</label>
                    <input style={inputStyle} value={f.processed || ''} onChange={e => setF('processed', e.target.value)} />
                  </div>
                  <div style={{ marginBottom: '0.2rem' }}>
                    <label style={labelStyle}>Notes</label>
                    <textarea style={{ ...inputStyle, minHeight: 46, resize: 'vertical' }} value={f.notes || ''} onChange={e => setF('notes', e.target.value)} />
                  </div>
                  <div style={{ height: 1, background: '#eee', margin: '0.95rem 0 0.9rem' }} />
                </div>
              );
            })()}

            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#555', marginBottom: '0.25rem' }}>Section</label>
            <select
              value={popupCat}
              onChange={e => savePopupCategory(e.target.value)}
              style={{ width: '100%', padding: '0.5rem', borderRadius: 8, border: '1px solid #ccc', fontSize: '0.9rem', marginBottom: '0.85rem' }}
            >
              {renderCategories.map(c => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>

            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#555', marginBottom: '0.25rem' }}>Link</label>
            <input
              type="url"
              value={popupLink}
              onChange={e => setPopupLink(e.target.value)}
              onBlur={savePopupLink}
              onKeyDown={e => { if (e.key === 'Enter') closeItemPopup(); if (e.key === 'Escape') setItemPopup(null); }}
              placeholder="https://..."
              style={{ width: '100%', padding: '0.5rem', borderRadius: 8, border: '1px solid #ccc', fontSize: '0.9rem', marginBottom: '1.1rem', boxSizing: 'border-box' }}
            />

            {/* Pinned to the bottom of the popup, over its padding, so the save status
                shows whichever field you're in. */}
            <div style={{ position: 'sticky', bottom: '-1.1rem', margin: '0 -1.25rem -1.1rem', padding: '0.7rem 1.25rem', background: '#fff', borderTop: '1px solid #eee', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
              <span role="status" style={{ fontSize: '0.8rem', lineHeight: 1.4, color: popupStatus && popupStatus !== 'saved' ? 'var(--color-danger)' : '#666' }}>
                {popupStatus === 'saved' ? '✓ Saved' : popupStatus || 'Changes save automatically'}
              </span>
              <button
                // Keep focus where it is, so a save on the way out can't move
                // this button from under the click.
                onMouseDown={e => e.preventDefault()}
                onClick={closeItemPopup}
                style={{ padding: '0.45rem 0.9rem', borderRadius: 8, border: 'none', background: '#111', color: '#fff', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
