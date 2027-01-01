---
title: Lost Your Word Document? How to Get It Back
date: 2027-01-01
author: Mclean Mbaga
category: technology-solutions
label: software
excerpt: Power cut, crash or a wrong click? Check Document Recovery, unsaved files, AutoRecover and the Recycle Bin in order to get your Word file back.
image: assets/posts/recover-unsaved-or-deleted-word-document-how-to-get-it-back.webp
imageAlt: Document page with a restore arrow around a clock, plus a folder and a cloud with a tick, on blue
imageCredit: Cover drawn by Mayobe Bros.
tags: [microsoft word, software, computer tips, backup]
---

The power went off, or Word closed by itself, or you clicked "Don't save" a second too fast. The assignment is due tonight and your stomach is cold. Take a breath. Very often a Word document is not gone, and there is an order of places to look. This post shows that order (in Swahili, "kurejesha hati ya Word iliyopotea"), then two settings and one habit that protect every file you write from now on.

## The short answer

- Do not save a new file over the old one. Do not keep working in a blank document.
- Close Word and open it again. It may show a Document Recovery panel by itself.
- If not, try File, then Info, then Manage Document, then Recover Unsaved Documents.
- Next, search for AutoRecover, backup and temporary files, and check the Recycle Bin.
- If the file was in OneDrive, check Version History.
- Turn AutoRecover to five minutes or less, and keep a second copy.

We cannot promise every file comes back. If Word never made a recovery file, there may be nothing to find. But these places are worth checking before you give up.

This post is about Microsoft Word on a Windows computer. Menu names differ between Word versions, so use the closest match on your screen. Our steps follow Microsoft's own support pages, as checked in December 2026.

## First, stay calm and do not make it worse

A few small habits make recovery more likely.

- If the file was deleted, stop using the computer for other things. Any use can create new files that may overwrite the space where the old one was.
- If Word crashed, do not start a new document and save it under the same name.
- If you are on a cyber cafe or shared computer, do not log out or shut down until you have looked. Your recovered file may be on that machine only.

## Method 1: let Word reopen and show Document Recovery

Microsoft says Word looks for AutoRecover files every time it starts. After an unexpected close, a Document Recovery panel usually opens by itself the next time you start Word.

1. Start Word.
2. Look at the "Document Recovery" panel. Files appear as "document name [Original]" or "[Recovered]".
3. Compare the date and time under each name, and open the newest one.
4. Click File, then Save As, and save it as a .docx file with a clear name, in a folder you know.

In Microsoft 365, you may instead see a message bar called "Recovered Unsaved File" with a Save button. If you close the panel, Microsoft suggests choosing "Yes, I want to view these files later", which is the safest option.

## Method 2: Recover Unsaved Documents

If Word does not show a recovery panel, open Word and try this route from Microsoft's page: File, then Info, then Manage Document, then Recover Unsaved Documents. A file window opens. Look for a file with a time close to when you were working, and open it.

If you find it, save it at once under a new name.

## Method 3: search for AutoRecover, backup and temporary files

Word keeps hidden helper files. Microsoft's page says to search for them in this order.

1. **AutoRecover files.** Microsoft 365 folders to check are `C:\Users\<UserName>\AppData\Roaming\Microsoft\Word` and `C:\Users\<UserName>\AppData\Local\Microsoft\Office\UnsavedFiles`, where `<UserName>` is your Windows user name. You can also search Start for ".asd". To open one, go in Word to File, then Open, then Browse, set the file type to "All Files", right-click the file and choose Open.
2. **Backup files.** These end in ".wbk" and the name starts with "Backup of". They exist only if the setting "Always create backup copy" was on (File, then Options, then Advanced, then Save).
3. **Temporary files.** These end in ".tmp" and the name may start with a tilde (~). Search Start for ".tmp" or "~", choose the Documents tab, and match the dates and times with your last edits. Open them through File, then Open, with file type "All files".

Be patient with this step. The file name may look strange. Check the date and time, and open the likely ones in Word.

## An example of how the order works

Say the power goes off at 9 p.m. while you are typing a 10-page assignment, and you had not yet pressed Save. You switch the computer on again and open Word. If a Document Recovery panel appears, you open the newest file in it and save it as a .docx at once. If the panel does not appear, you try Recover Unsaved Documents. Only if both fail do you go searching through folders.

Each step is small. Moving through them in order keeps you calm, and calm people make fewer mistakes with a file they cannot afford to lose.

## Check the Recycle Bin

If you deleted the file yourself, open the Recycle Bin on the desktop. Look for files ending in .doc, .docx or .dot, right-click the one you want and choose Restore. It returns to its old folder.

## If the file was in OneDrive

Microsoft says to leave AutoSave on for files stored in OneDrive or SharePoint. For Microsoft 365 subscribers, AutoSave saves every few seconds. If your file was there, you may be able to go back to a saved copy from before. On Windows, click the file name at the top of the window, choose Version History, find a saved copy, then choose Open version and Restore. Microsoft says versions are added about every 10 minutes while you are editing.

Keeping work in the cloud is the safest habit, as our post on [backing up your computer files with free cloud storage](/post/technology-solutions/software/back-up-your-computer-files-free-cloud-storage/) explains.

## If it was deleted for good

If the file is not in the Recycle Bin and is not in a backup, there is still one Microsoft tool. Windows File Recovery, available from the Microsoft Store, works on Windows 10 version 2004 or later and is meant for files that cannot be restored from the Recycle Bin.

Be honest with yourself about the limits. Microsoft warns that any use of your computer can create files that may overwrite this free space at any time. It also says recovery on cloud storage and network shares is not supported. Check your backups first. If the tool feels too technical, ask a careful friend or a trusted technician, and do not hand over private files without thought.

We have not tested third-party recovery programs and we cannot recommend them.

## Stop it happening again

Prevention is calm, not shame. Three steps:

1. **Turn on AutoRecover and set it to five minutes or less.** In Word, choose File, then Options, then Save, then set "Save AutoRecover information every" to a number. Microsoft recommends five minutes or less for files kept on your own computer.
2. **Name and save early.** The moment you start a document, save it with a clear name. Then press Ctrl and S often, especially after a long paragraph.
3. **Keep a second copy.** A flash disk can fail or be lost. A free cloud folder or a copy sent to your own email gives you a second chance.

If you write assignments, our post on [formatting an assignment in Word](/post/technology-solutions/software/format-an-assignment-in-word-headings-page-numbers-contents/) helps you build a clean document from the start. Keep in mind that this post covers Word only. If you use the free [LibreOffice](/post/technology-solutions/software/libreoffice-free-alternative-to-word-and-excel/), it has its own recovery features, and we have not covered them here.

## Common questions

### Why did Word not ask me to recover anything?

Word can only recover what it saved. If AutoRecover was off, or the interval was long, or the document had never been saved at all, there may be no recovery file. Check the other places above, and then set AutoRecover for the future.

### Does this work for Excel and PowerPoint?

Excel has a similar recovery option, but we could not open a current Microsoft page on it, so we do not describe it here. Look at Microsoft's own support page for your program.

### Is AutoSave the same as AutoRecover?

No. AutoSave saves your changes continuously, but Microsoft says it applies only when the file is stored on OneDrive or SharePoint for Microsoft 365 subscribers. AutoRecover keeps a hidden copy every few minutes for files on your own computer, to help after a crash.

### Can I recover a Word file from a phone?

We have no tested steps for Word on a phone or in a web browser, so we cannot say. Check the app's own help page.

## What to do next

1. If you are in trouble right now, close Word, reopen it and look at the Document Recovery panel first.
2. Then try Recover Unsaved Documents, the AutoRecover folders, and the Recycle Bin.
3. When you have your file back, save it under a new name in two places.
4. Set AutoRecover to five minutes and make saving a habit.

## Sources and further reading

- [How to recover unsaved Word documents, Microsoft Learn](https://learn.microsoft.com/en-us/office/troubleshoot/word/recover-lost-unsaved-corrupted-document)
- [Recover your Microsoft 365 files, Microsoft Support](https://support.microsoft.com/office/recover-your-microsoft-365-files-dc901de2-acae-47f2-9175-fb5a91e9b3c8)
- [Change save frequency and where Word AutoRecovery files are stored, Microsoft Support](https://support.microsoft.com/en-us/office/change-save-frequency-and-where-word-autorecovery-files-are-stored-ddd81816-39ff-48f4-989e-8bf1db78b2d9)
- [What is AutoSave?, Microsoft Support](https://support.microsoft.com/office/collab-files/what-is-autosave)
- [Recover lost files on Windows 10, Microsoft Support](https://support.microsoft.com/windows/recover-lost-files-on-windows-10-61f5b28a-f5b8-3cc2-0f8e-a63cb4e1d4c4)
