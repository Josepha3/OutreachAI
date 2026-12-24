import type { Profile } from "../api";

type Field = { key: string; label: string; kind?: "lines" | "long" };
type Item = Record<string, string | string[]>;

const skillLists = [
  ["programmingLanguages", "Programming languages"],
  ["frameworks", "Frameworks and libraries"],
  ["technicalSkills", "Tools and technical skills"],
  ["interests", "Professional interests"],
] as const;

const sections: { key: "education" | "experience" | "projects"; title: string; noun: string; fields: Field[] }[] = [
  {
    key: "education",
    title: "Education",
    noun: "education",
    fields: [
      { key: "school", label: "School" },
      { key: "degree", label: "Degree" },
      { key: "field", label: "Field of study" },
      { key: "dates", label: "Dates" },
    ],
  },
  {
    key: "experience",
    title: "Work experience",
    noun: "job",
    fields: [
      { key: "title", label: "Title" },
      { key: "organization", label: "Organization" },
      { key: "dates", label: "Dates" },
      { key: "highlights", label: "Highlights (one per line)", kind: "lines" },
    ],
  },
  {
    key: "projects",
    title: "Projects",
    noun: "project",
    fields: [
      { key: "name", label: "Name" },
      { key: "description", label: "Description", kind: "long" },
      { key: "technologies", label: "Technologies (one per line)", kind: "lines" },
    ],
  },
];

type Props = { profile: Profile; onChange: (profile: Profile) => void };

export default function ProfileEditor({ profile, onChange }: Props) {
  return (
    <>
      <section className="card grid">
        <h2>Skills and interests</h2>
        {skillLists.map(([key, label]) => (
          <label key={key}>
            {label} (one per line)
            <textarea
              rows={5}
              value={profile[key].join("\n")}
              onChange={(e) => onChange({ ...profile, [key]: e.target.value.split("\n") })}
            />
          </label>
        ))}
      </section>

      {sections.map((section) => {
        const items = profile[section.key] as Item[];
        const update = (next: Item[]) => onChange({ ...profile, [section.key]: next });
        const blank = Object.fromEntries(section.fields.map((f) => [f.key, f.kind === "lines" ? [] : ""]));

        return (
          <section className="card" key={section.key}>
            <h2>{section.title}</h2>
            {items.map((item, index) => (
              <fieldset key={index}>
                <legend>{section.title} {index + 1}</legend>
                {section.fields.map((field) => {
                  const set = (value: string | string[]) =>
                    update(items.map((other, i) => (i === index ? { ...other, [field.key]: value } : other)));
                  const value = item[field.key] ?? "";
                  return (
                    <label key={field.key} className={field.kind ? "wide" : ""}>
                      {field.label}
                      {field.kind ? (
                        <textarea
                          rows={3}
                          value={Array.isArray(value) ? value.join("\n") : value}
                          onChange={(e) => set(field.kind === "lines" ? e.target.value.split("\n") : e.target.value)}
                        />
                      ) : (
                        <input maxLength={100} value={value as string} onChange={(e) => set(e.target.value)} />
                      )}
                    </label>
                  );
                })}
                <button type="button" className="ghost" onClick={() => update(items.filter((_, i) => i !== index))}>
                  Remove
                </button>
              </fieldset>
            ))}
            <button type="button" className="link" onClick={() => update([...items, blank])}>
              Add {section.noun}
            </button>
          </section>
        );
      })}
    </>
  );
}
