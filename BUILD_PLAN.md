# Roadmap

What exists today is in the [README](README.md), with the limits in [SECURITY.md](SECURITY.md). These are the directions we would
like to take next. None of it is promised, and issues and pull requests are welcome.

**Changes that pass alone but fail together.** When a task is finished, Keelfleet already warns teammates whose branches use a function
or route it changed. Next: check again when a teammate's branch changes, and look at imports and call arguments, not only names.

**Verified "done".** A test command per task, run in a place where an agent's code can do no harm, with failures sent back
automatically. An optional second look by another vendor's model.

**Learning.** Checkpoints that know when a CLI compacts its conversation, and a way to share approved lessons.

**Platforms.** More engines, native Windows, an npm package, and a desktop app.

**Inside.** `server.js` has grown large. It will be split by area: backups, demos and usage first, sessions last.
