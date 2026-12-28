/** A line of the legend, as it is read on the screen. */
export interface Label {
  name: string;
  color: string;
  /** its value, or why the line is not drawn */
  figure: string;
  drawn: boolean;
  priced?: string;
}

/** Pixels of the image for each one of the design, to look sharp on any screen. */
const SCALE = 3;
const MARGIN = 20;
/** From the edge to the names, past the swatch. */
const INDENT = MARGIN + 26;

/**
 * A PNG with the legend above the chart. It is drawn by hand because an SVG turned into an image has neither the app's
 * typeface nor the permission of the security policy.
 */
export function chartImage(title: string, labels: Label[], chart: SVGSVGElement): Promise<Blob | null> {
  const styles = getComputedStyle(chart);
  const color = (value: string) => value.replace(/^var\((.+)\)$/, (_, name: string) => styles.getPropertyValue(name).trim());
  const font = (size: number, weight = 400) => `${weight} ${size}px ${styles.fontFamily}`;
  const width = chart.width.baseVal.value + 2 * MARGIN;
  const right = width - MARGIN;

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;

  // the height depends on how many lines the names take, so the legend is placed before the canvas gets its size
  let y = MARGIN + 14;
  const titleY = y;
  y += 14;
  const rows = labels.map((label, index) => {
    // the portfolio itself goes first and larger
    const main = index === 0;
    const nameFont = main ? font(20, 600) : font(16);
    const figureFont = main && label.drawn ? font(30, 300) : font(16);
    const lineHeight = main ? 26 : 21;
    context.font = figureFont;
    const room = right - INDENT - context.measureText(label.figure).width - 12;
    context.font = nameFont;
    const names = wrap(context, label.name, room);
    const baseline = y + (main ? 30 : 22);
    y = baseline + (names.length - 1) * lineHeight;
    if (label.priced) y += 18;
    y += 10;
    return { ...label, nameFont, figureFont, lineHeight, room, names, baseline };
  });
  const chartY = y + 12;

  // this also resets the context
  canvas.width = Math.round(width * SCALE);
  canvas.height = Math.round((chartY + chart.height.baseVal.value + MARGIN) * SCALE);
  context.scale(SCALE, SCALE);
  const text = color('var(--text)');
  const secondary = color('var(--secondary)');
  context.fillStyle = color('var(--page)');
  context.fillRect(0, 0, canvas.width, canvas.height);

  // smaller when it does not fit in a narrow phone
  context.font = font(14);
  context.font = font(Math.min(14, (14 * (right - MARGIN)) / context.measureText(title).width));
  context.fillStyle = secondary;
  context.fillText(title, MARGIN, titleY);

  for (const row of rows) {
    context.fillStyle = color(row.color);
    context.beginPath();
    context.roundRect(MARGIN, row.baseline - 8, 18, 4, 2);
    context.fill();

    context.fillStyle = text;
    context.font = row.nameFont;
    row.names.forEach((line, index) => context.fillText(line, INDENT, row.baseline + index * row.lineHeight, row.room));

    context.fillStyle = row.drawn ? text : secondary;
    context.font = row.figureFont;
    context.textAlign = 'right';
    context.fillText(row.figure, right, row.baseline);
    context.textAlign = 'left';

    if (row.priced) {
      context.fillStyle = secondary;
      context.font = font(13);
      context.fillText(row.priced, INDENT, row.baseline + (row.names.length - 1) * row.lineHeight + 18);
    }
  }

  context.translate(MARGIN, chartY);
  for (const element of chart.children) drawElement(context, element);

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** What the comparison draws: lines, paths and texts, with the look that the styles give them. */
function drawElement(context: CanvasRenderingContext2D, element: Element) {
  const style = getComputedStyle(element);
  context.strokeStyle = style.stroke;
  context.lineWidth = parseFloat(style.strokeWidth);
  context.lineCap = style.strokeLinecap as CanvasLineCap;
  context.lineJoin = style.strokeLinejoin as CanvasLineJoin;

  if (element instanceof SVGLineElement) {
    context.beginPath();
    context.moveTo(element.x1.baseVal.value, element.y1.baseVal.value);
    context.lineTo(element.x2.baseVal.value, element.y2.baseVal.value);
    context.stroke();
  } else if (element instanceof SVGPathElement) {
    context.stroke(new Path2D(element.getAttribute('d')!));
  } else if (element instanceof SVGTextElement) {
    const at = [element.textContent, Number(element.getAttribute('x')), Number(element.getAttribute('y'))] as const;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.textAlign = style.textAnchor === 'middle' ? 'center' : (style.textAnchor as 'start' | 'end');
    context.fillStyle = style.fill;
    if (style.stroke !== 'none') context.strokeText(...at);
    context.fillText(...at);
  }
}

/** Whole words in lines of at most `room`; a longer word stays alone. */
function wrap(context: CanvasRenderingContext2D, text: string, room: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const longer = `${lines.at(-1)} ${word}`;
    if (lines.length && context.measureText(longer).width <= room) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

export function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  // some browsers read it after the click
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
