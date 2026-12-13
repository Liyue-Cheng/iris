<!-- iris-document-operations-protocol version="1" sha="65d4baeb0b22" -->

# Moving, renaming and deleting Iris documents

This guide applies when the user asks you to move or rename a document, rename, flatten or delete a section, delete a document, or delete a workspace. Iris performs the same operations from its interface; when you perform them yourself, you are responsible for everything below. Resolve all paths from the project root.

## Before you start

Work out the complete set of paths that will change before touching anything: each document, its companion directory `<name>.assets/`, and, for sections and workspaces, everything inside them. If Iris may have the affected documents open with unsaved edits, ask the user to save or close them first. Do not change a document's type folder unless the user asks; moving between `issue/` and another type also changes which workflow statuses are valid, so ask the user how to map the status.

## Moving or renaming a document

1. Check the target. A document and its companion directory share a stem, and the whole stem must be free: no `<stem>.md`, `<stem>.html`, `<stem>.htm` or `<stem>.assets` may already exist in the target folder, compared case-insensitively. If it is taken, stop and report the conflict.
2. Move the document and its companion directory together, renaming the directory to match the new filename. Never leave a companion directory behind or merge it into another document's.
3. Rewrite the moved document's own relative links. Its base directory has changed, so every relative Markdown link, image, HTML `href` or `src` and CSS `url()` must be recomputed to reach the same target from the new location. Do the same for links in `.md`, `.html`, `.svg` and `.css` files inside the companion directory that point outside it.
4. Rewrite inbound references. Search every document and companion text file under `.iris/` for relative links to the old document path or anything inside its old companion directory, and update them. Update matching entries in every `artifacts.txt` and `quick-access.txt`; their paths are project-root-relative, not document-relative.
5. Leave URLs with a scheme, absolute paths and fragment-only links alone. Keep each link's existing style, including `./` prefixes, trailing slashes, URL encoding and `#fragment` or `?query` suffixes.

## Renaming, flattening or deleting a section

Renaming a section moves every document under it; apply the document rules above to each one. Also rename the section's entry in its parent folder's `order.txt`, if present.

Flattening a section moves its contents into the parent folder. Check every child for name and stem conflicts first. Insert the section's own ordering from its `order.txt` into the parent's `order.txt` where the section stood, then remove the section's `order.txt` and the empty folder.

Deleting a section deletes every document in it; apply the deletion rules below.

## Deleting documents and workspaces

Delete each document together with its companion directory. Prefer the system recycle bin or trash so the deletion can be undone; if that is not possible, tell the user that deletion will be permanent before proceeding. If a companion path is a symbolic link or not a directory, stop and report it.

Deletion leaves inbound references dangling. List the links and the `artifacts.txt` and `quick-access.txt` entries that point to deleted paths, and ask the user whether to remove them. Never delete external files or other documents that a deleted document links to or lists.

## Things Iris does not track

Iris only rewrites references inside `.iris/`. Search the rest of the project, such as source code, README files and agent entry files, for the old paths and report any matches; change them only if the user agrees. Also report companion files in formats you did not rewrite, such as JavaScript, JSON or PDF, that may contain paths.

## Finishing

Confirm that every moved path exists at its destination and nothing remains at the source. Search `.iris/` again for the old paths to confirm no references were missed. If a step fails partway, restore what you already changed rather than leaving a half-moved document. Terminals that Iris opened on a moved or deleted document still carry the old `FOCUS_DOC`; tell the user to reopen them. Report every file you moved, deleted or edited, and anything left unverified.
