import JSZip from 'jszip'

/**
 * 极简 XLSX 生成器（零额外依赖，基于已有的 JSZip）。
 * 支持：多工作表、表头加粗底色、冻结首行、列宽、百分比格式、文本 / 数字单元格。
 * 单元格文本一律走 inlineStr，省去 sharedStrings，兼容 Excel / WPS / Numbers。
 */

export type CellValue = string | number | null | undefined

export type ColumnFormat = 'text' | 'number' | 'percent'

export interface SheetColumn {
  header: string
  /** 列宽（字符数），缺省 14 */
  width?: number
  /** percent 列传入 0~1 的数值，显示为 0.0% */
  format?: ColumnFormat
}

export interface SheetSpec {
  name: string
  columns: SheetColumn[]
  rows: CellValue[][]
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // XML 1.0 不允许的控制字符（保留 \t \n \r）
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
}

/** 0 → A, 25 → Z, 26 → AA */
function colName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

/** 工作表名：去掉非法字符、限 31 字符，重名自动加序号 */
function safeSheetName(name: string, used: Set<string>): string {
  const base = name.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet'
  let candidate = base
  let i = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = `(${i})`
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`
    i += 1
  }
  used.add(candidate.toLowerCase())
  return candidate
}

function cellXml(ref: string, value: CellValue, format: ColumnFormat | undefined): string {
  if (value == null || value === '') return ''
  if (typeof value === 'number' && Number.isFinite(value)) {
    // 百分比单元格走 style 2（numFmt 0.0%），其余数字用常规样式
    if (format === 'percent') return `<c r="${ref}" s="2"><v>${Math.round(value * 10000) / 10000}</v></c>`
    return `<c r="${ref}"><v>${value}</v></c>`
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`
}

function sheetXml(spec: SheetSpec): string {
  const cols = spec.columns
    .map((col, i) => `<col min="${i + 1}" max="${i + 1}" width="${col.width ?? 14}" customWidth="1"/>`)
    .join('')
  const headerCells = spec.columns
    .map((col, i) => `<c r="${colName(i)}1" s="1" t="inlineStr"><is><t>${escapeXml(col.header)}</t></is></c>`)
    .join('')
  const bodyRows = spec.rows
    .map((row, r) => {
      const rowNum = r + 2
      const cells = spec.columns
        .map((col, c) => cellXml(`${colName(c)}${rowNum}`, row[c], col.format))
        .join('')
      return `<row r="${rowNum}">${cells}</row>`
    })
    .join('')
  return (
    `${XML_DECL}<worksheet xmlns="${MAIN_NS}">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/>` +
    (cols ? `<cols>${cols}</cols>` : '') +
    `<sheetData><row r="1" ht="20" customHeight="1">${headerCells}</row>${bodyRows}</sheetData>` +
    `</worksheet>`
  )
}

function stylesXml(): string {
  return (
    `${XML_DECL}<styleSheet xmlns="${MAIN_NS}">` +
    `<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Microsoft YaHei"/></font>` +
    `<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFEDEFF7"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="3">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` +
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  )
}

export async function buildXlsx(sheets: SheetSpec[]): Promise<Blob> {
  if (!sheets.length) throw new Error('没有可导出的工作表')
  const zip = new JSZip()
  const used = new Set<string>()
  const names = sheets.map((sheet) => safeSheetName(sheet.name, used))

  const contentTypes =
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    sheets
      .map(
        (_sheet, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join('') +
    `</Types>`

  const rootRels =
    `${XML_DECL}<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`

  const workbook =
    `${XML_DECL}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
    `<sheets>` +
    names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    `</sheets>` +
    `</workbook>`

  const workbookRels =
    `${XML_DECL}<Relationships xmlns="${PKG_REL_NS}">` +
    sheets
      .map(
        (_sheet, i) =>
          `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/>` +
    `</Relationships>`

  zip.file('[Content_Types].xml', contentTypes)
  zip.file('_rels/.rels', rootRels)
  zip.file('xl/workbook.xml', workbook)
  zip.file('xl/_rels/workbook.xml.rels', workbookRels)
  zip.file('xl/styles.xml', stylesXml())
  sheets.forEach((sheet, i) => {
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet))
  })

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE'
  })
}
