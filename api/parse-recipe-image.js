// Vercel serverless function: parses recipe screenshots/photos via Claude Vision
// Auto-routed at /api/parse-recipe-image

import heicConvert from 'heic-convert';
import { englishRecipe } from '../lib/translateRecipe.js';
import { anthropicFailure } from '../lib/aiErrors.js';

const MAX_IMAGES = 8;

// Decodes one base64 image (bare or data-URI), sniffs the real format from its
// magic bytes and converts HEIC to JPEG. Returns { mediaType, base64Data }, or
// { status, error, ... } for the caller to send back.
async function decodeImage(image) {
  let mediaType = 'image/jpeg';
  let base64Data = String(image);
  const dataUriMatch = base64Data.match(/^data:(image\/\w+);base64,/);
  if (dataUriMatch) {
    mediaType = dataUriMatch[1];
    base64Data = base64Data.replace(/^data:image\/\w+;base64,/, '');
  }
  base64Data = base64Data.replace(/\s+/g, '');

  const invalidCharMatch = base64Data.match(/[^A-Za-z0-9+/=]/);
  if (invalidCharMatch) {
    return {
      status: 400,
      error: `Base64 contains invalid character "${invalidCharMatch[0]}" (code ${invalidCharMatch[0].charCodeAt(0)}) at position ${invalidCharMatch.index}`,
    };
  }

  let decodedBuffer;
  try {
    decodedBuffer = Buffer.from(base64Data, 'base64');
  } catch (err) {
    return { status: 400, error: `Base64 decode failed: ${err.message}` };
  }
  const firstBytes = decodedBuffer.slice(0, 16).toString('hex');
  const lastBytes = decodedBuffer.slice(-8).toString('hex');

  let detectedFormat = 'unknown';
  if (decodedBuffer[0] === 0xff && decodedBuffer[1] === 0xd8 && decodedBuffer[2] === 0xff) {
    detectedFormat = 'jpeg';
    mediaType = 'image/jpeg';
  } else if (decodedBuffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a') {
    detectedFormat = 'png';
    mediaType = 'image/png';
  } else if (decodedBuffer.slice(0, 4).toString('ascii') === 'GIF8') {
    detectedFormat = 'gif';
    mediaType = 'image/gif';
  } else if (decodedBuffer.slice(0, 4).toString('ascii') === 'RIFF' && decodedBuffer.slice(8, 12).toString('ascii') === 'WEBP') {
    detectedFormat = 'webp';
    mediaType = 'image/webp';
  } else if (decodedBuffer.slice(4, 12).toString('ascii') === 'ftypheic' || decodedBuffer.slice(4, 12).toString('ascii') === 'ftypheix' || decodedBuffer.slice(4, 12).toString('ascii') === 'ftypmif1') {
    try {
      const jpegArrayBuffer = await heicConvert({ buffer: decodedBuffer, format: 'JPEG', quality: 0.85 });
      decodedBuffer = Buffer.from(jpegArrayBuffer);
      base64Data = decodedBuffer.toString('base64');
      detectedFormat = 'jpeg';
      mediaType = 'image/jpeg';
    } catch (err) {
      return { status: 500, error: `HEIC decode failed: ${err.message}` };
    }
  } else {
    return { status: 400, error: `Unrecognized image format. First 16 bytes (hex): ${firstBytes}`, decodedLength: decodedBuffer.length };
  }

  // JPEG sanity: must end with FFD9 (EOI marker). Truncated JPEGs cause Claude
  // to return "Could not process image" with no specific reason.
  if (detectedFormat === 'jpeg') {
    const tail = decodedBuffer.slice(-2).toString('hex');
    if (tail !== 'ffd9') {
      return {
        status: 400,
        error: `JPEG appears truncated — missing EOI marker. Last 8 bytes: ${lastBytes}, length: ${decodedBuffer.length}, base64 length: ${base64Data.length}`,
      };
    }
  }

  return { mediaType, base64Data };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // `images` carries several photos of ONE recipe (a cookbook spread, a
  // card's front and back). `image` is the original single-photo shape and is
  // still sent by older app builds.
  const body = req.body || {};
  const rawImages = Array.isArray(body.images) ? body.images.filter(Boolean) : (body.image ? [body.image] : []);
  if (rawImages.length === 0) {
    return res.status(400).json({ error: 'Missing image (base64) in request body' });
  }
  if (rawImages.length > MAX_IMAGES) {
    return res.status(400).json({ error: `Too many photos — send at most ${MAX_IMAGES} per recipe` });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });
  }

  const imageBlocks = [];
  for (let i = 0; i < rawImages.length; i++) {
    const decoded = await decodeImage(rawImages[i]);
    if (decoded.error) {
      const { status, error, ...rest } = decoded;
      const label = rawImages.length > 1 ? `Photo ${i + 1}: ` : '';
      return res.status(status).json({ ...rest, error: label + error });
    }
    imageBlocks.push({
      type: 'image',
      source: { type: 'base64', media_type: decoded.mediaType, data: decoded.base64Data },
    });
  }

  const multiNote = imageBlocks.length > 1
    ? `\n\nThere are ${imageBlocks.length} images. They are consecutive pages or parts of the SAME single recipe (e.g. ingredients on one page and steps on the next, or a card's front and back). Combine them into ONE recipe in page order, and do not repeat an ingredient or step just because it appears on more than one image.`
    : '';

  const prompt = `You are reading a recipe from an image. The layout could be ANY of:
- A standard recipe (Title, "Ingredients:" list, "Instructions:" steps)
- A photo of a recipe card or cookbook page
- A spreadsheet/table with columns like Instructions, Quantity, Measurement, Ingredient (or Unit, Item, Amount, Qty)
- A sticky note or hand-written list

Extract the recipe and return ONLY a JSON object with these exact keys:

{
  "title": "(recipe name; empty string if none visible)",
  "ingredients": ["(one ingredient per array element, e.g. '9 large eggs', '2 tbsp olive oil')"],
  "instructions": "(steps as a single string, one step per line, separated by \\n; do not number)",
  "servings": "(number of servings as a string, or empty string)",
  "category": "(one of: breakfast, lunch-dinner, snack, dessert, drink — or empty string)"
}

CRITICAL — handle tabular layouts carefully:
- If the image shows columns labeled "Quantity", "Measurement", "Ingredient" (or similar like Unit/Item/Amount/Qty), each ROW is ONE ingredient. Combine the quantity + measurement + ingredient cells from each row into a single natural string and put it in the ingredients array.
- If the image has BOTH an "Instructions" column AND ingredient columns, you must extract BOTH independently:
    - Instructions cells → joined into the "instructions" field (one step per line)
    - Quantity + Measurement + Ingredient cells from each row → one entry in the "ingredients" array
- A row may have an instruction step paired with an ingredient — extract both, do not skip either side.
- An empty Instructions cell does NOT mean skip the row — the ingredient on that row is still valid.
- An empty Ingredient cell with a non-empty Instructions cell is still a valid instruction step.

Rules:
- Return ONLY the JSON object — no markdown, no commentary, no code fence
- Each ingredient is one array element, formatted naturally (combine qty + unit + name)
- Strip trailing zeros from numeric quantities ("9.00" → "9", "1.50" → "1.5")
- Skip section headers in ingredients (e.g. "For the sauce:") and skip column headers themselves
- Use "" for missing strings, [] for missing ingredients
- Write the recipe in English. If it is in Spanish (or any other language), translate the title, ingredients and instructions into English — keep every quantity as written and use English unit names (taza → cup, cucharada → tbsp, cucharadita → tsp)
- Never return an empty ingredients array if any ingredient text is visible in the image${multiNote}`;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        // Haiku, not Sonnet: a few times cheaper per photo and reads printed recipe/workout
        // text well. If extraction quality drops, switching back is this one line.
        model: 'claude-haiku-4-5-20251001',
        max_tokens: imageBlocks.length > 1 ? 4096 : 2048,
        messages: [
          {
            role: 'user',
            content: [
              ...imageBlocks,
              { type: 'text', text: prompt },
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text();
      const aiFail = anthropicFailure(response.status, errBody);
      if (aiFail) return res.status(aiFail.status).json(aiFail.body);
      return res.status(502).json({ error: `Claude API error: ${response.status}`, details: errBody });
    }

    const result = await response.json();
    const text = result.content?.[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return res.status(500).json({ error: 'Could not parse recipe from image', raw: text });
    }

    const recipe = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(recipe.ingredients)) recipe.ingredients = [];
    if (typeof recipe.title !== 'string') recipe.title = '';
    if (typeof recipe.instructions !== 'string') recipe.instructions = '';
    if (typeof recipe.servings !== 'string') recipe.servings = '';
    if (typeof recipe.category !== 'string') recipe.category = '';
    // The prompt asks for English; this catches a reply that came back in
    // Spanish anyway. Ingredients here are plain lines, not structured rows.
    return res.status(200).json(await englishRecipe(recipe, { structured: false }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
