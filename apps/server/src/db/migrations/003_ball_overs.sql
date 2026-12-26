-- Finds one over, or one cycle, without reading every ball ever bowled.
CREATE INDEX ON balls (match_id, cycle, innings, over);
