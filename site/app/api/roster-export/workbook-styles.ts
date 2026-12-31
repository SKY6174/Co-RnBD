// Publish the style indexes with the XML so the client can choose by column kind.
const cellFormats: string[] = [];
function format(numFmt: number, fill: number, align: string, font = 0, border = 1) {
  const indent = align === 'center' ? '' : ' indent="1"';
  const xf = `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"
    applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="${align}" vertical="center" wrapText="1"${indent}/></xf>`;
  return cellFormats.push(xf) - 1;
}

// Keep the original four slots for operators with a page open across a release.
format(0, 0, 'left', 0, 0);
const heading = format(0, 2, 'center', 1, 2);
const time = format(164, 0, 'center');
const number = format(3, 0, 'right');
export const formats = {
  heading,
  choiceHeading: format(0, 3, 'center', 1, 2),
  text: [format(49, 0, 'left'), format(49, 4, 'left')],
  key: [format(49, 5, 'left', 2), format(49, 6, 'left', 2)],
  choice: [format(49, 0, 'center'), format(49, 4, 'center')],
  number: [number, format(3, 4, 'right')],
  time: [time, format(164, 4, 'center')],
};

const fills = ['103E37', '146755', 'F1F7F5', 'E8F5EF', 'D8EEE6'];
const highlights = [
  ['12604B', 'D8F4E7'], // complete
  ['895209', 'FFF0CD'], // pending
  ['983A43', 'FDE5E4'], // inactive
];
export const styles = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts>
  <fonts count="3">
    <font><name val="맑은 고딕"/><sz val="10"/><color rgb="FF243C38"/></font>
    <font><name val="맑은 고딕"/><b/><sz val="10"/><color rgb="FFFFFFFF"/></font>
    <font><name val="맑은 고딕"/><b/><sz val="10"/><color rgb="FF104C41"/></font>
  </fonts>
  <fills count="${fills.length + 2}">
    <fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    ${fills.map(color => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`).join('')}
  </fills>
  <borders count="3">
    <border/>
    <border><right style="hair"><color rgb="FFE1EEEA"/></right><bottom style="hair"><color rgb="FFD3E5DF"/></bottom></border>
    <border><right style="thin"><color rgb="FFFFFFFF"/></right><bottom style="medium"><color rgb="FF9CD368"/></bottom></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="${cellFormats.length}">${cellFormats.join('')}</cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  <dxfs count="${highlights.length}">${highlights.map(([ink, background]) =>
    `<dxf><font><b/><color rgb="FF${ink}"/></font><fill><patternFill><bgColor rgb="FF${background}"/></patternFill></fill></dxf>`
  ).join('')}</dxfs>
</styleSheet>`;
