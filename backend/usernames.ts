import { randomInt } from "node:crypto"

// Invite codes use an unambiguous alphabet (no 0/O/1/I) so they're easy to read aloud.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// Invite codes gate class access, so they use crypto randomness — Math.random
// is predictable enough to make guessing feasible.
export function generateInviteCode(length = 6): string {
  let out = ""
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  }
  return out
}

const ADJECTIVES = [
  "brave", "calm", "clever", "swift", "bright", "bold", "keen", "jolly",
  "lucky", "mighty", "noble", "quick", "sunny", "witty", "zany", "eager",
  "fuzzy", "gentle", "happy", "merry",
]

const ANIMALS = [
  "otter", "fox", "lynx", "wolf", "hawk", "panda", "koala", "tiger",
  "heron", "moose", "raven", "finch", "gecko", "bison", "robin", "crane",
  "lemur", "ibis", "newt", "puma",
]

function slugify(name: string, max = 16): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "")
  return s || "class"
}

// e.g. "algebra-201-brave-otter-37"
export function generateStudentName(className: string): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)]
  const num = Math.floor(Math.random() * 90) + 10
  return `${slugify(className)}-${adj}-${animal}-${num}`
}
