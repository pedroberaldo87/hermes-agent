/** Ask for one JSON file and read it as text; resolves null when the person cancels. */
export function pickJsonFile(): Promise<null | string> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'application/json,.json'
    input.addEventListener('change', () => {
      const file = input.files?.[0]

      if (!file) {
        resolve(null)

        return
      }

      void file.text().then(resolve, () => resolve(null))
    })
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

/** `name-2026-12-02.json`, safe for any filesystem. */
export const datedFilename = (stem: string) =>
  `${stem.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'hermes'}-${new Date().toISOString().slice(0, 10)}.json`
