# Security and data

Only the people you choose can open a file you post to Artifact Share. File contents are stored in Cloudflare R2. TechTalk, Inc. runs the service.

## Who can open a file

Artifact Share checks each time a file is opened that the person is allowed to view it. Everyone has to sign in, unless you share the file with anyone who has the link.

People sign in with Google, Microsoft, or a code sent to their email address. Google sign-in gives us details such as a name and email address. It does not ask for permission to read files in Google Drive.

[Choose who can view](/guides/who-can-view) explains the choices.

## How posted HTML runs

HTML can contain programs, so posted content runs on a different domain, separate from the Artifact Share screens.

- Posted HTML cannot read the sign-in details of the person viewing it.
- It can connect only to outside addresses that Artifact Share allows, such as those for loading libraries.
- If a file wants to use the microphone or share the screen, the viewer is asked first.

## Control sharing outside your company

- The owner and admins set the default and the maximum number of days a link lasts.
- On the Team plan, you can turn link sharing off for the whole workspace. It starts turned off in new Team workspaces.
- On the Team plan, the inventory can list only the files that use link sharing.

## When we review a file

Anyone can report a file that is shared with anyone who has the link. A sudden rise in views and some other signals can also start an automated abuse review. The review may send the text of the file to an AI provider. The [privacy policy](/privacy) lists what is sent and to whom.

If we find a problem, we may pause link sharing for the file and email the owner. The owner and the specific people added to the file can still open it. The owner can ask for a review.

## Get your files out

| Method                                 | What it covers                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| The **…** menu on the shared page      | Download HTML and Markdown, or copy Markdown                                     |
| The download button on the shared page | The original PDF or video                                                        |
| The CLI `download` command             | Every type of file, including static sites. It can also download a whole project |

```bash
npx --yes @artifactshare/cli download --project-id <id> --output ./backup
```

You cannot export the whole workspace at once.

## Delete files

Deleting a file removes its stored content and every version. **Deleted files cannot be restored.** Download the file first if you may need it. Backups may keep a copy for a while.

For workspaces on a paid plan, we back up the contents of published files once a day in case of a failure. When you delete a file or the workspace moves to the Free plan, we remove it from the backup after about 30 days. We use this backup for recovery. You cannot use it to bring back a deleted file yourself.

Removing a member from the workspace does not delete their files.

## Good to know

- The service is in early availability and has no service level agreement (SLA).
- We use Google Analytics 4 to understand how the service is used. You can turn analytics off in Settings at any time.
- The source code is on [GitHub](https://github.com/artifactshare/artifactshare). You can read it, change it, and run it on your own servers. Conditions apply, and it is not open source.

The [terms of service](/terms) and the [privacy policy](/privacy) are the formal conditions. For anything not covered here, write to support@artifactshare.com.
