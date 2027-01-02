import { MarkdownRender } from '@/components/Common/MarkdownRender';
import { FilesAttachmentRender } from "../Common/AttachmentRender";
import { Note } from '@shared/lib/types';
import { BlinkoStore } from '@/store/blinkoStore';
import { observer } from 'mobx-react-lite';
import { ReferencesContent } from './referencesContent';
import { useRef, type ComponentProps, type ReactNode } from 'react';

type NotePreviewProps = Omit<ComponentProps<typeof MarkdownRender>, 'contentRef'> & {
  attachments?: Note['attachments'];
  columns?: number;
  children?: ReactNode;
};

export const NotePreview = observer(({ attachments, columns, children, ...markdown }: NotePreviewProps) => {
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <MarkdownRender {...markdown} contentRef={contentRef} />
      {children}
      {!!attachments?.length && (
        <div className="my-2 empty:hidden">
          <FilesAttachmentRender files={attachments} columns={columns} content={markdown.content} contentRef={contentRef} preview />
        </div>
      )}
    </>
  );
});

interface NoteContentProps {
  blinkoItem: Note;
  blinko: BlinkoStore;
  isExpanded?: boolean;
  isShareMode?: boolean;
}

export const NoteContent = observer(({ blinkoItem, blinko, isExpanded, isShareMode }: NoteContentProps) => {
  return (
    <NotePreview
      content={blinkoItem.content}
      attachments={blinkoItem.attachments}
      onChange={(newContent) => {
        if (isShareMode) return;
        blinkoItem.content = newContent
        blinko.upsertNote.call({ id: blinkoItem.id, content: newContent, refresh: false })
      }}
      isShareMode={isShareMode}
      largeSpacing={isShareMode || isExpanded}
    >
      <ReferencesContent blinkoItem={blinkoItem} className={`${isExpanded ? 'my-4' : 'my-2'}`} />
    </NotePreview>
  );
});
