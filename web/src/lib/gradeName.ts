// Match only within the relevant Rutgers subject. Never merge on initials alone.
const aliases = new Map<string,string>();
function alias(subjects: string, from: string, to: string) {
  for (const subject of subjects.split(" ")) aliases.set(subject + "|" + from, to);
}
alias("750", "ALBA, GABE", "ALBA, GABRIEL");
alias("090", "SEWELL, ROBB", "SEWELL, ROBERT");
alias("090", "WYRTZEN, DAVE", "WYRTZEN, DAVID");
alias("090", "SCOTT, ROB", "SCOTT, ROBERT");
alias("160", "SHIN, YEUNGGYO", "SHIN, YEUNG-GYO");
alias("220", "PRUSA, TOM", "PRUSA, THOMAS");
alias("220", "BHUYAN, SUE", "BHUYAN, SUSAN");
alias("351 355", "DUFFY, MIKE", "DUFFY, MICHAEL");
alias("355", "MORRIS, TIM", "MORRIS, TIMOTHY");
alias("450", "BARONE, DAN", "BARONE, DANIEL");
alias("460", "MILLER, KEN", "MILLER, KENNETH");
alias("574", "JUNG, SUJIN", "JUNG, SU JIN");
alias("574", "KIM, CHI HOON", "KIM, CHI-HOON");
alias("730", "HAUSMAN, DAN", "HAUSMAN, DANIEL");
alias("790", "ZUCKER, GREG", "ZUCKER, GREGORY");
alias("790", "HERMAN, DAN", "HERMAN, DANIEL");
alias("790", "FRASER, JIM", "FRASER, JAMES");
alias("830", "FOELS, ROB", "FOELS, ROBERT");
alias("960", "BUYSKE, STEVE", "BUYSKE, STEVEN");

export function gradeName(course: string, name: string) {
  const subject = course.split(":")[1];
  return name.split(" + ").map(part => {
    const key = part.trim().toUpperCase().replace(/, */g, ", ");
    if (course === "01:160:162" && key === "LANGOWSKI") return "LANGOWSKI, BRYAN";
    if (["01:447:380","01:119:154"].includes(course) && key === "GLODOWSKI TROTT") return "GLODOWSKI, DOREEN";
    return aliases.get(subject + "|" + key) ?? part;
  }).sort().join(" + ");
}
