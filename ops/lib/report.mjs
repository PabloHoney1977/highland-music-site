// Collects what each step found and did, and prints it as a plain-English checklist:
// in the log as it goes, and as the run's summary page on GitHub at the end.
//
// Dry run is the default. A dry run reads everything and changes nothing; it says
// "Would …" for each change. Only `--apply` (the "apply" box in GitHub) makes changes.

export class Report {
  constructor({ title, apply }) {
    this.title = title;
    this.apply = apply;
    this.sections = [];
    this.cur = null;
    this.errors = 0;
    this.todo = [];
  }

  section(name) {
    this.cur = { name, lines: [] };
    this.sections.push(this.cur);
    console.log(`\n== ${name}`);
  }

  #line(icon, msg) {
    if (!this.cur) this.section('General');
    this.cur.lines.push(`${icon} ${msg}`);
    console.log(`${icon} ${msg}`);
  }

  ok(msg) { this.#line('✅', msg); }
  info(msg) { this.#line('ℹ️', msg); }
  warn(msg) { this.#line('⚠️', msg); }
  skip(msg) { this.#line('⏭️', msg); }

  error(msg) {
    this.errors++;
    this.#line('❌', msg);
  }

  // Something only a person can do (no API exists). Listed again at the top of the summary.
  manual(msg) {
    this.todo.push(`**${this.cur?.name ?? 'General'}:** ${msg}`);
    this.#line('👉', msg);
  }

  // A change. In a dry run, reports what would happen and returns null without calling fn.
  // With apply, runs fn and returns its result; a failure is reported, not thrown, so the
  // other steps still run.
  async change(msg, fn) {
    if (!this.apply) {
      this.#line('📝', `Would ${lowerFirst(msg)}`);
      return null;
    }
    try {
      const out = await fn();
      this.#line('🛠️', `Done: ${msg}`);
      return out ?? true;
    } catch (e) {
      this.error(`${msg} — ${e.message}`);
      return null;
    }
  }

  markdown() {
    const out = [`# ${this.title}`, ''];
    out.push(this.apply ? '_Changes were applied._' : '_Dry run: nothing was changed. Tick "apply" to make the 📝 changes._', '');
    if (this.errors) out.push(`**${this.errors} problem(s) — see ❌ below.**`, '');
    if (this.todo.length) {
      out.push('## For you to do by hand', '', ...this.todo.map((t) => `- ${t}`), '');
    }
    for (const s of this.sections) {
      out.push(`## ${s.name}`, '', ...s.lines.map((l) => `- ${l}`), '');
    }
    return out.join('\n');
  }
}

function lowerFirst(s) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}
