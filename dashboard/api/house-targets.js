/**
 * Vercel Serverless Function: /api/house-targets
 *
 * Tusk's bear / base / bull for BSE, MCX and NSE as the Valuation Model tab shows them:
 * the "ADR estimate" table's weighted average for today, the end of the next FY
 * (y1) and the FY after (y2), with the P/Es used. OctoTusk's server reads it and shows
 * these in place of the numbers in the three vF Excel files.
 *
 *   GET → 200 { generated_at, exchanges: { bse: {…} | null, mcx, nse }, unavailable: { bse: 'why' } }
 *         401 without the token; 503 without the database settings; 502 when the saved
 *         inputs could not be read or the files could not be used.
 *
 * y1 = today × (1 + discount to today) × (1 + discount to FY end); y2 = y1 × 1.18: the
 * steps of the vF files' Summary sheet. An exchange whose table lacks a method, whose saved
 * inputs cannot be used or whose fixed inputs are for another year is null with the reason,
 * never a partial average.
 *
 * The saved inputs are the point: if they cannot be read this answers 502 and never the
 * file's defaults, which would look like a real change of target. No names go out.
 *
 * Auth: `Authorization: Bearer <PULSE_READ_TOKEN>`, as /api/pulse (OctoTusk already holds
 * it). The path is outside the Microsoft sign-in (middleware.js PUBLIC_PATHS), so this
 * check is the only gate: unset, or under 32 characters, refuses every call.
 */

const core = require('./_house-targets-core.js');
const { authorised } = require('./pulse.js');
const { readAll, configured } = require('./valuation-inputs.js');

let targets = null;   // built once per function instance, from the files deployed with it

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!authorised(req.headers.authorization, process.env.PULSE_READ_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  if (req.method && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!configured()) return res.status(503).json({ error: 'Saved valuation inputs are not set up' });

  let saved;
  try {
    saved = await readAll();
  } catch (e) {
    console.error('house-targets: saved inputs:', e.message);
    return res.status(502).json({ error: 'The saved inputs could not be read' });
  }
  try {
    targets = targets || core.makeTargets();
    const out = targets(saved);
    Object.entries(out.unavailable).forEach(([ex, why]) => console.log(`house-targets: ${ex}: ${why}`));
    return res.status(200).json({ generated_at: new Date().toISOString(), ...out });
  } catch (e) {
    console.error('house-targets: model:', e.message);
    return res.status(502).json({ error: 'The model could not be run' });
  }
};
