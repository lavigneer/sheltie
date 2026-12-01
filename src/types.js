// The data shapes the shared modules pass around, for the type checker
// (npm run typecheck). Only JSDoc refers to this file (import("./types.js")),
// so scripts/build.mjs never copies it into mods/.

/** @typedef {import("./config.js").Settings} Settings */

/**
 * A ticket as a tracker's list() or view() gives it.
 * @typedef {object} TrackerTicket
 * @property {string} key
 * @property {string} label short form for display
 * @property {string} ref its part of a branch name
 * @property {string} summary
 * @property {string} status
 * @property {string[]} components
 * @property {string[]} labels
 * @property {string} project
 * @property {string | null} repo GitHub: the issue's "owner/repo"
 */

/**
 * A ticket carrying its own tracker: listTickets and viewTicket add `tracker`
 * (the one that listed or found it) and `homes` (the repos whose own tracker
 * listed it).
 * @typedef {TrackerTicket & { tracker: Tracker, homes?: Repo[] }} Ticket
 */

/**
 * A repo: a local main checkout (localRepos: `path` set) or one only known
 * by its slug (findRepo: `path` null).
 * @typedef {object} Repo
 * @property {string | null} path
 * @property {string} name
 * @property {string | null} slug "owner/repo" on GitHub, null when not there
 * @property {Settings | null} [settings] its own settings (REPO_FILE)
 * @property {Tracker | null} [tracker] its own tracker
 * @property {string | null} [problem] what's wrong with its REPO_FILE
 */

/** @typedef {"passed" | "failed" | "pending"} Checks */

/**
 * A pull request (prs.js prDetails).
 * @typedef {object} PR
 * @property {string} slug
 * @property {number} number
 * @property {string | null} [updatedAt] when GitHub last changed it (probePRs
 *   compares it: unchanged, its details are not looked up again)
 * @property {string} url
 * @property {string} title
 * @property {string} [body] its description (where a ticket key may be named)
 * @property {"OPEN" | "CLOSED" | "MERGED"} state
 * @property {boolean} draft
 * @property {string | null} review reviewDecision, e.g. "APPROVED"
 * @property {Checks | null} checks null when the PR has no checks
 * @property {number} [checksPassed] how many of its checks passed
 * @property {number} [checksTotal] how many checks it has
 * @property {string} branch
 * @property {string | null} [base] the branch it merges into (a stack's PRs
 *   chain by it: the one based on another comes after it)
 * @property {string} head
 * @property {boolean} autoMerge GitHub will merge it on its own (auto-merge
 *   on, or in a merge queue)
 * @property {"MERGEABLE" | "CONFLICTING" | "UNKNOWN"} mergeable
 * @property {"MERGEABLE" | "CONFLICTING" | null} settled the last mergeable
 *   GitHub had worked out (carried over while it's UNKNOWN)
 * @property {number | null} unresolved unresolved review threads (open PRs)
 */

/** A PR a tracker links to a ticket. @typedef {{ slug: string, number: number }} PRRef */

/**
 * One piece of work on a ticket (work.js joinWork): a branch, maybe checked out
 * in a worktree, maybe with a PR.
 * @typedef {object} WorkItem
 * @property {Repo} repo
 * @property {string | null} branch
 * @property {string | null} worktree
 * @property {PR | null} pr
 */

/** @typedef {"start" | "review" | "done"} Step */

/**
 * A ticket tracker (tracker.js; made by tracker-jira.js and tracker-github.js).
 * @typedef {object} Tracker
 * @property {string} name
 * @property {() => Promise<TrackerTicket[]>} list your tickets
 * @property {(key: string) => Promise<TrackerTicket | null>} view null when there's
 *   no such ticket; throws when the tracker can't be reached
 * @property {(key: string, step: Step, status?: string | null) => Promise<string | null>} move
 *   returns a note, or null when there's nothing to do
 * @property {(key: string, urgent?: boolean) => Promise<string | null>} url where to see it in
 *   the browser, null when it can't tell
 * @property {(key: string) => string} viewCommand a shell command that prints it
 * @property {(key: string) => string} labelOf
 * @property {(text: string | null, slug?: string | null) => string[]} keysIn
 *   keys a branch name or PR text (in repo slug) mentions
 * @property {(keys: string[], repos: Repo[]) => Promise<Map<string, PRRef[]>>} linkedPRs
 * @property {(keys: string[]) => Promise<Map<string, TrackerTicket | Error | null>>} viewMany
 *   view for many keys at once (a batched query): each key's ticket, null for none, an
 *   Error for a failed lookup; a key that isn't a ticket is null
 * @property {(ticket: TrackerTicket) => { target: string, why: string }[]} suggest
 *   repos the tracker itself suggests
 */

/**
 * A ticket a worktree's branch names, resolved to its tracker (tracker.js
 * ticketOfBranch).
 * @typedef {object} TicketHandle
 * @property {string} key
 * @property {string} label short form for display
 * @property {Tracker} tracker the one it's in
 * @property {(urgent?: boolean) => Promise<string | null>} url
 * @property {(step: Step, status?: string | null) => Promise<string | null>} move
 */

export {};

/**
 * A PR awaiting your review (prs.js reviewQueue).
 * @typedef {object} Review
 * @property {string} slug
 * @property {number} number
 * @property {string} url
 * @property {string} title
 * @property {string} author
 * @property {string} requestedAt ISO time of the last request to you (or a team)
 * @property {number} additions
 * @property {number} deletions
 */
