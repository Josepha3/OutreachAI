/** Fictional labelled data for ranking tests and the benchmark. relevance: 2 high, 1 some, 0 none. */
export const goal =
  "Find software engineers and recruiters who could help me secure a Summer 2027 software engineering internship.";

const c = (name: string, role: string, company: string, relevance: number) => ({
  name,
  email: `${name.toLowerCase().replace(/\W+/g, ".")}@fixture.example`,
  role,
  company,
  relevance,
});

export const fixtures = [
  c("Ana Ruiz", "University Recruiter", "Northwind Labs", 2),
  c("Ben Okoro", "Software Engineer", "Lumen Forge", 2),
  c("Chi Tran", "Senior Backend Developer", "HarborByte", 2),
  c("Dev Patel", "Engineering Manager", "Quillstack", 2),
  c("Eli Stone", "Technical Recruiter", "Cobalt Grid", 2),
  c("Fay Lin", "Talent Acquisition Partner", "Brightpeak", 2),
  c("Gus Moreau", "Full Stack Developer", "Tidalworks", 2),
  c("Hana Sato", "Data Engineer", "Ironleaf", 1),
  c("Ivo Marek", "Product Manager", "Pixel Harbor", 1),
  c("Jia Wu", "Research Scientist", "Orchard Software", 1),
  // Titles the keyword rules cannot classify: the embedding model has to help here.
  c("Kit Vale", "Member of Technical Staff", "Fernlabs", 2),
  c("Lou Berg", "Campus Programs Lead", "Northwind Labs", 1),
  c("Mo Ali", "Sales Director", "Lumen Forge", 0),
  c("Nia Cole", "Marketing Specialist", "HarborByte", 0),
  c("Oto Fric", "Accountant", "Quillstack", 0),
  c("Pia Roos", "Legal Counsel", "Cobalt Grid", 0),
  c("Quin Hale", "Head Chef", "Saltmarsh Kitchen", 0),
  c("Rae Kim", "Dental Hygienist", "Maple Clinic", 0),
];

/** Share of the top k that is relevant, and nDCG (1 is a perfect ordering). */
export function quality(ranked: { email: string }[], k = 8) {
  const relevance = new Map(fixtures.map((f) => [f.email, f.relevance]));
  const dcg = (values: number[]) => values.slice(0, k).reduce((sum, r, i) => sum + (2 ** r - 1) / Math.log2(i + 2), 0);
  const got = ranked.map((r) => relevance.get(r.email) ?? 0);
  return {
    precision: got.slice(0, k).filter((r) => r > 0).length / k,
    ndcg: dcg(got) / dcg(fixtures.map((f) => f.relevance).sort((a, b) => b - a)),
  };
}
