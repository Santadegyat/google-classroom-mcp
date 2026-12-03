/**
 * Field masks captured from the Classroom web client. The internal read RPCs
 * reject requests (status 13 / 3) unless a mask of the expected shape is sent.
 */
export const MASK_COURSE_LIST = [1,1,null,null,1,1,null,1,[null,1,null,1,null,1,[1,1,1,1,1,1],null,[1],1,1,1,1,[1,1],[1,1]],1,1,null,null,1,null,null,null,null,null,null,[1,1,1,1,1,1,1],1,null,null,1,null,null,null,[1,1],1,1,null,null,1,1,1,1,null,1,1,[null,null,null,null,1,1,null,null,1,null,null,null,null,null,null,null,null,1,1,1,1,1,1],null,[1,1,1],[1,1,null,1],1,1,1,[[[1,1,1],1],[[[1,1]]],1],null,1,[1,1],null,null,1,null,[null,null,1],1];

export const MASK_USER = [1,1,null,1,null,1,null,null,1,1,1,1,null,null,1];

export const MASK_MATERIALS = [[null,1,1,1,1,1,null,1,1,1,1,1,1,null,[[1,1,1,1,1],1,1,1,1,1,1],[[1,1,1,1,1],1,1,1,[1,1],1],1,null,1,[[1,1,1,1,1],1,1],1,[[1,1,1,1,1],1]],1];

const ITEM_BASE = [1,1,1,1,1,null,null,[1,1,1,null,1,1,1],1,1,1,1,1,1,null,null,null,null,1,null,null,null,1,[1],1,[null,null,1,1,1,null,1]];
const GRADABLE = [1,1,1,1,1,1,[1],1,null,[1,1],1,1,null,1,[[1,1,[],[null,1]],1,1],null,null,1,1];
export const MASK_STREAM_ITEM = [
  [ITEM_BASE, GRADABLE, [null,1], null, [1,1]],
  [ITEM_BASE],
  [ITEM_BASE, GRADABLE, [1]],
  null,
  null,
  [ITEM_BASE],
];

export const MASK_COURSE_ROSTER = [null,1,null,null,null,null,1,null,null,null,null,null,null,null,null,null,null,1,null,null,null,null,1,null,null,null,null,null,null,null,null,1,1,null,null,null,null,null,null,null,null,[1,null,1,1,1,1,1,0,0,1],null,null,null,null,null,null,null,null,null,1,1];

export const MASK_COURSE_USER = [1,[null,1],[1],1,1,1,1,1,1,1,1,1,null,null,null,null,null,1];

export const MASK_ADDONS = [1,1,1,1,1,1,1,1,1,1,1,1,[1,1,1,1],1,1,[1],1,1];

export const MASK_SUBMISSION = [null,1,null,null,1,null,1,1,1,null,null,null,1,null,[1],null,null,null,1,1,1,null,null,null,[[1,1]],[[1,1]],[1,[[1,1,[],[null,1,1]],1,1,1]],null,null,null,null,1];

export const MASK_SELF = [1,1,[null,1,null,1,1,1,1,1,null,1,1,1,1,null,1,1],1,1,1,null,1,1,1,1,1,1,1,1,null,null,null,null,1,1,null,null,null,1,1,1,1,1,null,1,1,null,1,[null,1,1,1,1,1,1,1,1,1,0,1],null,1,1];

export const MASK_COMMENT = [1,1,1,1,null,null,[1],1,null,3,[1,null,1]];

export const MASK_TOPIC = [1,1,1];
