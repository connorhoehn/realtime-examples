// frontend/src/components/PostFeed.tsx
//
// Post feed section card for a room — all sub-components co-located as unexported internals.
// Only PostFeed is exported.
//
// Migrated to @connorhoehn/ui-components composites (Card / Button / Textarea /
// Avatar / EmptyState / Spinner) + bundled Tailwind tokens. Zero inline styles
// (load-bearing frontend rule).

import { useState, useEffect } from 'react';
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  Spinner,
  Textarea,
} from '@connorhoehn/ui-components';
import { usePosts } from '../hooks/usePosts';
import { useLikes } from '../hooks/useLikes';
import type { PostItem } from '../hooks/usePosts';
import type { GatewayMessage } from '../types/gateway';
import { CommentThread } from './CommentThread';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type OnMessageFn = (handler: (msg: GatewayMessage) => void) => () => void;

interface PostFeedProps {
  idToken: string | null;
  roomId: string | null;
  onMessage: OnMessageFn;
}

// ---------------------------------------------------------------------------
// Constants — same EMOJIS array as ReactionButtons.tsx
// ---------------------------------------------------------------------------

const EMOJIS = ['❤️', '😂', '👍', '👎', '😮', '😢', '😡', '🎉', '🔥', '⚡', '💯', '🚀'] as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(createdAt: string): string {
  const diff = Date.now() - new Date(createdAt).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return createdAt.slice(0, 10);
}

function decodeUserId(idToken: string | null): string | null {
  if (!idToken) return null;
  try {
    return (JSON.parse(atob(idToken.split('.')[1])) as { sub: string }).sub;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// CreatePostForm (internal)
// ---------------------------------------------------------------------------

interface CreatePostFormProps {
  onCreate: (content: string) => Promise<void>;
  loading: boolean;
}

function CreatePostForm({ onCreate, loading }: CreatePostFormProps) {
  const [content, setContent] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setFormError(null);
    try {
      await onCreate(content.trim());
      setContent('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create post');
    }
  };

  return (
    <form onSubmit={(e) => { void handleSubmit(e); }}>
      <Textarea
        value={content}
        onChange={e => setContent(e.target.value)}
        placeholder="What's on your mind?"
        maxLength={10000}
        rows={3}
        className="mb-2"
      />
      <div className="flex justify-end">
        <Button type="submit" disabled={!content.trim() || loading}>
          {loading ? 'Posting…' : 'Post'}
        </Button>
      </div>
      {formError && (
        <div className="mt-1.5 text-sm text-red-600">{formError}</div>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
// LikeButton (internal)
// ---------------------------------------------------------------------------

interface LikeButtonProps {
  idToken: string | null;
  roomId: string | null;
  postId: string;
  onMessage: OnMessageFn;
}

function LikeButton({ idToken, roomId, postId, onMessage }: LikeButtonProps) {
  const { isLiked, likeCount, toggle, whoLiked } = useLikes({ idToken, roomId, postId, onMessage });

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => void toggle()}
        aria-label="Like post"
        className={`gap-1 ${isLiked ? 'text-indigo-600' : 'text-slate-400'}`}
      >
        <span aria-hidden="true">&#10084;</span>
        <span>{likeCount}</span>
      </Button>
      {whoLiked.length > 0 && (
        <span className="ml-1 text-xs text-slate-500">
          Liked by: {whoLiked.slice(0, 3).map(p => p.displayName).join(', ')}
          {whoLiked.length > 3 ? ` and ${whoLiked.length - 3} more` : ''}
        </span>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// EmojiReactionBar (internal)
// ---------------------------------------------------------------------------

interface EmojiReactionBarProps {
  idToken: string | null;
  roomId: string | null;
  postId: string;
  onMessage: OnMessageFn;
}

function EmojiReactionBar({ idToken, roomId, postId, onMessage }: EmojiReactionBarProps) {
  const { reactWithEmoji } = useLikes({ idToken, roomId, postId, onMessage });

  return (
    <div className="flex flex-wrap gap-0">
      {EMOJIS.map(emoji => (
        <Button
          key={emoji}
          variant="ghost"
          size="sm"
          onClick={() => void reactWithEmoji(emoji)}
          title={emoji}
          aria-label={`React with ${emoji}`}
        >
          {emoji}
        </Button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PostCard (internal)
// ---------------------------------------------------------------------------

interface PostCardProps {
  post: PostItem;
  idToken: string | null;
  roomId: string | null;
  currentUserId: string | null;
  onMessage: OnMessageFn;
  onEdit: (postId: string, content: string) => Promise<void>;
  onDelete: (postId: string) => Promise<void>;
}

function PostCard({ post, idToken, roomId, currentUserId, onMessage, onEdit, onDelete }: PostCardProps) {
  const [shown, setShown] = useState(!post._fadeIn);
  const [showComments, setShowComments] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState(post.content);

  useEffect(() => {
    if (post._fadeIn) {
      const timer = setTimeout(() => setShown(true), 10);
      return () => clearTimeout(timer);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const isOwn = post.authorId === currentUserId;

  return (
    <div
      className={`mb-4 border-b border-slate-100 pb-4 transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`}
    >
      {/* Header */}
      <div className="mb-2 flex items-center gap-2">
        <Avatar name={post.authorId} size={32} />
        <div className="flex-1">
          <span className="text-base font-semibold text-slate-900">{post.authorId}</span>
          <span className="ml-2 text-sm text-slate-400">{relativeTime(post.createdAt)}</span>
        </div>
      </div>

      {/* Body */}
      {editMode ? (
        <div className="mb-2">
          <Textarea
            value={editContent}
            onChange={e => setEditContent(e.target.value)}
            rows={3}
            className="mb-2"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => { void onEdit(post.postId, editContent); setEditMode(false); }}
              disabled={!editContent.trim()}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => { setEditMode(false); setEditContent(post.content); }}
            >
              Discard Changes
            </Button>
          </div>
        </div>
      ) : (
        <div className="mb-2 mt-2 text-base text-slate-700">
          {post.content}
        </div>
      )}

      {/* PostActions */}
      <div className="mt-1 flex flex-wrap items-center gap-4 text-sm">
        <LikeButton idToken={idToken} roomId={roomId} postId={post.postId} onMessage={onMessage} />
        <EmojiReactionBar idToken={idToken} roomId={roomId} postId={post.postId} onMessage={onMessage} />
        <Button
          variant="ghost"
          size="sm"
          className="text-slate-500"
          onClick={() => setShowComments(prev => !prev)}
        >
          Comment
        </Button>
        {isOwn && !editMode && (
          <Button variant="ghost" size="sm" className="text-slate-400" onClick={() => setEditMode(true)}>
            Edit
          </Button>
        )}
        {isOwn && !showConfirmDelete && !editMode && (
          <Button variant="ghost" size="sm" className="text-slate-400" onClick={() => setShowConfirmDelete(true)}>
            Delete
          </Button>
        )}
        {isOwn && showConfirmDelete && (
          <div role="group" aria-label="Confirm delete post" className="flex items-center gap-1.5">
            <span className="text-xs text-slate-700">Delete this post?</span>
            <Button size="sm" variant="secondary" onClick={() => setShowConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger-solid"
              onClick={() => { void onDelete(post.postId); setShowConfirmDelete(false); }}
            >
              Delete
            </Button>
          </div>
        )}
      </div>

      {/* Inline CommentThread */}
      {showComments && (
        <CommentThread
          idToken={idToken}
          roomId={roomId}
          postId={post.postId}
          onMessage={onMessage}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PostFeed (exported)
// ---------------------------------------------------------------------------

export function PostFeed({ idToken, roomId, onMessage }: PostFeedProps) {
  const { posts, createPost, editPost, deletePost, loading, hasMore, loadMore } = usePosts({ idToken, roomId, onMessage });

  const currentUserId = decodeUserId(idToken);

  return (
    <Card padding="lg">
      <CreatePostForm onCreate={createPost} loading={loading} />
      <div className="my-4 border-t border-slate-200" />
      {hasMore && (
        <Button
          variant="secondary"
          fullWidth
          className="mb-4"
          onClick={() => void loadMore()}
          disabled={loading}
        >
          {loading ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {loading && posts.length === 0 ? (
        <div className="flex items-center justify-center gap-2 p-4 text-slate-500">
          <Spinner size="sm" /> Loading...
        </div>
      ) : posts.length === 0 ? (
        <EmptyState
          title="No posts yet"
          description="Be the first to post in this room."
        />
      ) : (
        posts.map(post => (
          <PostCard
            key={post.postId}
            post={post}
            idToken={idToken}
            roomId={roomId}
            currentUserId={currentUserId}
            onMessage={onMessage}
            onEdit={editPost}
            onDelete={deletePost}
          />
        ))
      )}
    </Card>
  );
}
