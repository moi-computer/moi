import {
  DEFAULT_THEME,
  NoteShapeUtil,
  allDefaultFontFaces,
  defaultAddFontsFromNode,
  type RichTextFontVisitor,
  type TLFontFace,
  type TLNoteShape
} from 'tldraw'

function isWebfont(face: TLFontFace) {
  return face.family !== 'tldraw_sans'
}

// tldraw 5.6 preloads this shared list in addition to the theme's own faces.
// Remove only the redundant Sans preload. Editors using the stock theme still
// load their Sans faces through that theme.
for (const face of [...allDefaultFontFaces]) {
  if (!isWebfont(face)) allDefaultFontFaces.splice(allDefaultFontFaces.indexOf(face), 1)
}

export function scratchpadThemes() {
  // SVG exports need the actual stack because they don't inherit Moi's CSS.
  const fontFamily = getComputedStyle(document.documentElement)
    .getPropertyValue('--default-sans')
    .trim()
  return {
    default: {
      ...DEFAULT_THEME,
      fonts: { ...DEFAULT_THEME.fonts, sans: { fontFamily } }
    }
  }
}

// Built-in shape utilities also request webfonts for rich text and note
// attribution independently of the theme, including during image export.
export const addScratchpadFonts: RichTextFontVisitor = (node, state, addFont) =>
  defaultAddFontsFromNode(node, state, face => {
    if (isWebfont(face)) addFont(face)
  })

class ScratchpadNote extends NoteShapeUtil {
  override getFontFaces(shape: TLNoteShape) {
    return super.getFontFaces(shape).filter(isWebfont)
  }
}

export const scratchpadShapeUtils = [ScratchpadNote]
