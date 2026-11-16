import { useEffect, useState } from "react"

type Orientation = "horizontal" | "vertical"
type Preference = "auto" | Orientation

const STORAGE_KEY = "demoer.tutorialLayout.orientation"
const NARROW = "(max-width: 767px)"

function readPreference(): Preference {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (v === "horizontal" || v === "vertical") return v
  } catch {
    /* localStorage unavailable */
  }
  return "auto"
}

/** Follows the viewport until the user toggles, then keeps their choice. */
export function usePanelOrientation(): { orientation: Orientation; toggle: () => void } {
  const [preference, setPreference] = useState<Preference>(readPreference)
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches)

  useEffect(() => {
    const mql = window.matchMedia(NARROW)
    const onChange = () => setNarrow(mql.matches)
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  const orientation = preference === "auto" ? (narrow ? "vertical" : "horizontal") : preference
  const toggle = () => {
    const next = orientation === "horizontal" ? "vertical" : "horizontal"
    setPreference(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      /* localStorage unavailable */
    }
  }
  return { orientation, toggle }
}
