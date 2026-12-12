export type Friendship = "none" | "sent" | "received" | "friends";

export type FriendPlayer = {
  id: string;
  name: string;
  rating: number;
  ratingAt?: number | null;
  avatarStyle: number | null;
  avatarPhotoId: string | null;
};

export type FriendPresence = { id: string; online: boolean; playing: boolean; justConnected?: true };

export type FriendHubInvitation = { id: string; hostName: string };
export type FriendHubResponse = { error?: string; invalidated?: true };
export type OutgoingInvitation = { friendId: string; state: "sent" | "refused" | "available"; until?: number };

export type FriendsList = {
  friends: (FriendPlayer & FriendPresence)[];
  incoming: FriendPlayer[];
};
