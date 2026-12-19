/**
 * Build an editing form from a microapi subsystem description, and read values back from it.
 * Nothing here is specific to one model.
 *
 *   const form = new MicroapiForm( document.getElementById('param-form'), description, options );
 *   form.populate( values );        // draw the form with these values
 *   const values = form.scrape();   // the complete set of values, ready to POST
 *   form.showErrors( problem.errors ) / form.clearErrors();
 *
 * `description` is what GET .../subsystems/{path}/description returns. `options`:
 *   idPrefix:  prefix for element ids (default 'f'), so several forms can share a page;
 *   help:      group or key => id of a help modal ('#help-<id>') to link from its legend;
 *   panelClass: group or key => extra CSS classes for its panel (or a field's box).
 *
 * Every field type in the spec is drawn: number, integer, boolean, enum, date, string, array
 * (of numbers or of enum values), set, map, and nested subsystems. Two arrays joined by a
 * `length` rule (rates and bands, say) are drawn as one table, with rows that can be added or
 * deleted. Limits from `edit` become the inputs' min, max and step, so jQuery validate checks
 * them; the server's rules (increasing bands, and so on) are checked when values are stored.
 */
class MicroapiForm {

    constructor( container, description, options ){
        this.container = container;
        this.description = description;
        this.enums = description.enums || {};
        this.options = Object.assign( { idPrefix: 'f', help: {}, panelClass: {} }, options || {} );
        this.values = null;
    }

    // ------------------------------------------------------------ public

    populate( values ){
        this.values = values;
        this.container.innerHTML = '';
        this.container.appendChild( this.renderPage( this.description, values ));
    }

    scrape(){
        return this.scrapeItems( this.description.items, this.description.rules || [], '' );
    }

    clearErrors(){
        $( this.container ).find( '.is-invalid' ).removeClass( 'is-invalid' ).removeAttr( 'title' );
    }

    /**
     * Mark the inputs that `errors` (a 422 problem's `errors`) refer to. Returns the errors
     * as text, with the fields' labels, for showing in a list.
     */
    showErrors( errors ){
        this.clearErrors();
        return errors.map( e => {
            const els = this.inputsFor( e.key || '', e.index );
            els.addClass( 'is-invalid' ).attr( 'title', e.message );
            const label = els.length ? (els.first().attr( 'data-label' ) || e.key) : e.key;
            const row = (e.index === undefined || e.index === null) ? '' : ' (row ' + (e.index + 1) + ')';
            return (label ? label + row + ': ' : '') + e.message;
        });
    }

    // ------------------------------------------------------------ ids and labels

    id( path, index ){
        return this.options.idPrefix + '-' + path.replace( /\./g, '__' ) +
            (index === undefined || index === null ? '' : '-' + index);
    }

    inputsFor( path, index ){
        if( index !== undefined && index !== null ){
            return $( '#' + this.id( path, index ));
        }
        const single = $( '#' + this.id( path ));
        return single.length ? single : $( this.container ).find( "[data-path='" + path + "']" );
    }

    static escape( s ){
        return String( s ).replace( /[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ));
    }

    static humanise( s ){
        const t = String( s ).replace( /_/g, ' ' );
        return t.charAt( 0 ).toUpperCase() + t.slice( 1 );
    }

    /** e.g. £pa, £pw, %, years. */
    static unitText( edit ){
        if( ! edit ) return '';
        const per = { year: 'pa', month: 'pm', week: 'pw', day: 'pd' }[edit.period] || '';
        const unit = edit.unit || '';
        if( unit == '£' || unit == '' ) return unit + per;
        return per ? unit + ' ' + per : unit;
    }

    static label( item ){
        return (item.text && item.text.label) || MicroapiForm.humanise( item.key || item.group || '' );
    }

    enumValues( name ){
        const e = this.enums[name];
        return e ? e.values.map( v => ({ value: v.value, label: (v.text && v.text.label) || MicroapiForm.humanise( v.value ) })) : [];
    }

    // ------------------------------------------------------------ layout

    el( html ){
        const t = document.createElement( 'template' );
        t.innerHTML = html.trim();
        return t.content.firstElementChild;
    }

    /** A legend, with a link to a help modal if the page has one for this group or key. */
    legend( item, tag ){
        const name = item.group || item.key;
        const help = this.options.help[name];
        const desc = item.text && item.text.description;
        var html = '<' + tag + ' class="' + (tag == 'legend' ? '' : 'h6 mb-0') + '"' +
            (desc ? ' title="' + MicroapiForm.escape( desc ) + '"' : '') + '>' +
            MicroapiForm.escape( MicroapiForm.label( item ));
        if( help && document.getElementById( 'help-' + help )){
            html += '<span class="text-success" role="button" data-bs-toggle="modal" data-bs-target="#help-' + help +
                '">&nbsp;&nbsp;<i class="bi bi-question-circle"></i></span>';
        }
        return html + '</' + tag + '>';
    }

    panel( item, extra ){
        const name = item.group || item.key;
        const cls = this.options.panelClass[name] || '';
        const fs = this.el( '<fieldset class="col border rounded-2 m-1 p-2 ' + cls + ' ' + (extra || '') + '"></fieldset>' );
        fs.insertAdjacentHTML( 'beforeend', this.legend( item, 'legend' ));
        return fs;
    }

    /**
     * The top level: each group is a panel; loose parameters share a panel labelled with the
     * page's name; each nested subsystem gets a full-width panel of its own, below.
     */
    renderPage( desc, values ){
        const outer = this.el( '<div class="container-fluid"></div>' );
        const row = this.el( '<div class="row"></div>' );
        outer.appendChild( row );
        const rules = desc.rules || [];
        var loose = null;
        const looseItems = [];
        const subsystems = [];
        for( const item of desc.items ){
            if( item.kind == 'group' ){
                const fs = this.panel( item );
                this.renderItems( fs, item.items, rules, values, '' );
                row.appendChild( fs );
            } else if( item.kind == 'subsystem' ){
                subsystems.push( item );
            } else {
                if( ! loose ){
                    loose = this.panel( { key: desc.subsystem, text: desc.text } );
                    row.appendChild( loose );
                }
                looseItems.push( item );
            }
        }
        // together, so that pairs of arrays among them become tables
        loose && this.renderItems( loose, looseItems, rules, values, '' );
        for( const item of subsystems ){
            outer.appendChild( this.renderSubsystem( item, values[item.key], item.key ));
        }
        return outer;
    }

    /** A nested subsystem, folded away until opened. */
    renderSubsystem( item, values, path ){
        const d = this.el( '<details class="border rounded-2 m-1 p-2"></details>' );
        d.insertAdjacentHTML( 'beforeend', '<summary>' + this.legend( item, 'span' ) + '</summary>' );
        const body = this.el( '<div class="pt-2"></div>' );
        d.appendChild( body );
        this.renderItems( body, item.items || [], item.rules || [], values, path + '.' );
        return d;
    }

    /** Pairs of arrays joined by a length rule, as [longer, shorter] key pairs. */
    static pairs( items, rules ){
        const keys = new Set( items.filter( i => i.kind == 'parameter' && i.type == 'array' ).map( i => i.key ));
        const out = [];
        for( const r of rules ){
            if( r.kind == 'length' && r.keys.length == 2 && keys.has( r.keys[0] ) && keys.has( r.keys[1] )){
                // relation: how keys[0]'s length relates to keys[1]'s
                out.push( r.relation == 'one_more' ? [r.keys[0], r.keys[1], r.relation] : [r.keys[1], r.keys[0], r.relation] );
            }
        }
        return out;
    }

    renderItems( parent, items, rules, values, prefix ){
        const pairs = MicroapiForm.pairs( items, rules );
        const paired = new Set( pairs.flatMap( p => [p[0], p[1]] ));
        const byKey = {};
        for( const i of items ) if( i.key ) byKey[i.key] = i;
        const done = new Set();
        for( const item of items ){
            if( item.kind == 'group' ){
                // a group inside a subsystem: a heading and its fields
                const box = this.el( '<div class="border-top mt-2 pt-1"></div>' );
                box.insertAdjacentHTML( 'beforeend', this.legend( item, 'div' ));
                this.renderItems( box, item.items, rules, values, prefix );
                parent.appendChild( box );
            } else if( item.kind == 'subsystem' ){
                parent.appendChild( this.renderSubsystem( item, values[item.key], prefix + item.key ));
            } else if( paired.has( item.key )){
                if( done.has( item.key )) continue;
                const p = pairs.find( p => p[0] == item.key || p[1] == item.key );
                done.add( p[0] ); done.add( p[1] );
                parent.appendChild( this.renderPairTable( byKey[p[0]], byKey[p[1]], p[2], values[p[0]], values[p[1]], prefix ));
            } else {
                parent.appendChild( this.renderField( item, values[item.key], prefix + item.key ));
            }
        }
    }

    // ------------------------------------------------------------ fields

    inputAttrs( item, path, index ){
        const edit = item.edit || {};
        const type = item.type == 'array' ? item.of : item.type;
        var step = 'any';
        if( type == 'integer' ){
            step = '1';
        } else if( edit.precision !== undefined ){
            step = String( Math.pow( 10, -edit.precision ));
        }
        var a = ' id="' + this.id( path, index ) + '" name="' + this.id( path, index ) + '" data-path="' + path + '"' +
            ' data-label="' + MicroapiForm.escape( MicroapiForm.label( item )) + '" step="' + step + '"';
        if( edit.min !== undefined ) a += ' min="' + edit.min + '"';
        if( edit.max !== undefined ) a += ' max="' + edit.max + '"';
        return a;
    }

    fieldBox( item, inner ){
        const cls = this.options.panelClass[item.key];
        return this.el( '<div class="mb-2' + (cls ? ' p-2 rounded-2 ' + cls : '') + '">' + inner + '</div>' );
    }

    labelHtml( item, path ){
        const unit = MicroapiForm.unitText( item.edit );
        const desc = item.text && item.text.description;
        return '<label for="' + this.id( path ) + '" class="form-label mb-0"' +
            (desc ? ' title="' + MicroapiForm.escape( desc ) + '"' : '') + '>' +
            MicroapiForm.escape( MicroapiForm.label( item )) + (unit ? ' (' + MicroapiForm.escape( unit ) + ')' : '') + '</label>';
    }

    renderField( item, value, path ){
        const esc = MicroapiForm.escape;
        switch( item.type ){
            case 'number':
            case 'integer':
                return this.fieldBox( item, this.labelHtml( item, path ) +
                    '<input type="number" class="form-control w-50"' + this.inputAttrs( item, path ) +
                    ' value="' + esc( value ?? '' ) + '"/>' );
            case 'boolean':
                return this.fieldBox( item, '<div class="form-check form-switch"><input class="form-check-input" type="checkbox"' +
                    this.inputAttrs( item, path ) + (value ? ' checked' : '') + '/>' +
                    '<label class="form-check-label" for="' + this.id( path ) + '">' + esc( MicroapiForm.label( item )) + '</label></div>' );
            case 'enum':
                return this.fieldBox( item, this.labelHtml( item, path ) +
                    '<select class="form-select w-auto"' + this.inputAttrs( item, path ) + '>' +
                    this.enumValues( item.enum ).map( v => '<option value="' + esc( v.value ) + '"' +
                        (v.value == value ? ' selected' : '') + '>' + esc( v.label ) + '</option>' ).join( '' ) + '</select>' );
            case 'date':
                return this.fieldBox( item, this.labelHtml( item, path ) +
                    '<input type="date" class="form-control w-auto"' + this.inputAttrs( item, path ) + ' value="' + esc( value ?? '' ) + '"/>' );
            case 'string':
                return this.fieldBox( item, this.labelHtml( item, path ) +
                    '<input type="text" class="form-control"' + this.inputAttrs( item, path ) + ' value="' + esc( value ?? '' ) + '"/>' );
            case 'set':
                return this.renderChoices( item, value || [], path );
            case 'array':
                return item.of == 'enum' ? this.renderChoices( item, value || [], path ) : this.renderList( item, value || [], path );
            case 'map':
                return this.renderMap( item, value || {}, path );
            default:
                return this.fieldBox( item, '<div class="text-muted small">' + esc( MicroapiForm.label( item )) +
                    ': this form can\'t edit a ' + esc( item.type ) + '</div>' );
        }
    }

    /**
     * Enum values to tick. The values already chosen come first, in their order, so an
     * unchanged list reads back exactly as it was.
     */
    renderChoices( item, value, path ){
        const name = item.enum || (item.keys && item.keys.enum);
        const all = this.enumValues( name );
        const order = value.concat( all.map( v => v.value ).filter( v => ! value.includes( v )));
        const labels = Object.fromEntries( all.map( v => [v.value, v.label] ));
        const boxes = order.map( (v, i) =>
            '<div class="form-check"><input class="form-check-input" type="checkbox" value="' + MicroapiForm.escape( v ) + '"' +
            this.inputAttrs( item, path, i ) + (value.includes( v ) ? ' checked' : '') + '/>' +
            '<label class="form-check-label small" for="' + this.id( path, i ) + '">' + MicroapiForm.escape( labels[v] || v ) + '</label></div>' );
        return this.fieldBox( item, '<div class="form-label mb-0">' + MicroapiForm.escape( MicroapiForm.label( item )) + '</div>' +
            '<div class="border rounded-2 p-1 overflow-auto" style="max-height: 12rem" data-choices="' + path + '">' + boxes.join( '' ) + '</div>' );
    }

    renderMap( item, value, path ){
        const keys = Object.keys( value );
        const rows = keys.map( k =>
            '<tr><td class="small align-middle">' + MicroapiForm.escape( MicroapiForm.humanise( k )) + '</td><td>' +
            '<input type="number" class="form-control form-control-sm" data-key="' + MicroapiForm.escape( k ) + '"' +
            this.inputAttrs( Object.assign( {}, item, { type: item.of } ), path + '.' + k ) + ' value="' + value[k] + '"/></td></tr>' );
        return this.fieldBox( item, '<div class="form-label mb-0">' + MicroapiForm.escape( MicroapiForm.label( item )) + '</div>' +
            '<table class="table table-sm mb-0" data-map="' + path + '"><tbody>' + rows.join( '' ) + '</tbody></table>' );
    }

    // ------------------------------------------------------------ editable lists and tables

    static icons( action ){
        return action == 'add' ?
            '<i class="bi-plus-circle text-success" style="font-size: 1rem"></i>' :
            '<i class="bi-dash-circle text-danger" style="font-size: 1rem"></i>';
    }

    /** One array of numbers, as rows that can be added or deleted. */
    renderList( item, value, path ){
        const box = this.fieldBox( item, '<div class="form-label mb-0">' + MicroapiForm.escape( MicroapiForm.label( item )) +
            (MicroapiForm.unitText( item.edit ) ? ' (' + MicroapiForm.escape( MicroapiForm.unitText( item.edit )) + ')' : '') + '</div>' );
        const table = this.el( '<table class="table table-sm table-striped mb-0" data-list="' + path + '"><tbody></tbody></table>' );
        box.appendChild( table );
        const draw = ( vals ) => {
            const tbody = table.querySelector( 'tbody' );
            tbody.innerHTML = vals.map( (v, i) =>
                '<tr><td><input type="number" class="form-control form-control-sm"' + this.inputAttrs( item, path, i ) +
                ' value="' + (v ?? '') + '"/></td>' +
                '<td class="align-middle"><span role="button" data-act="add" data-i="' + i + '">' + MicroapiForm.icons( 'add' ) + '</span></td>' +
                '<td class="align-middle"><span role="button" data-act="del" data-i="' + i + '">' + MicroapiForm.icons( 'del' ) + '</span></td></tr>' ).join( '' ) +
                (vals.length ? '' : '<tr><td colspan="3"><span role="button" data-act="add" data-i="0">' + MicroapiForm.icons( 'add' ) + '</span></td></tr>');
        };
        table.addEventListener( 'click', ev => {
            const b = ev.target.closest( '[data-act]' );
            if( ! b ) return;
            const vals = this.readList( table, item.of );
            const i = parseInt( b.dataset.i );
            b.dataset.act == 'add' ? vals.splice( i, 0, 0 ) : vals.splice( i, 1 );
            draw( vals );
        });
        draw( value );
        return box;
    }

    /**
     * Two arrays joined by a length rule, e.g. rates and the bands they apply up to. With
     * `one_fewer`, the top row has no band.
     */
    renderPairTable( longItem, shortItem, relation, longVals, shortVals, prefix ){
        const esc = MicroapiForm.escape;
        const lp = prefix + longItem.key, sp = prefix + shortItem.key;
        const head = ( it ) => esc( MicroapiForm.label( it )) +
            (MicroapiForm.unitText( it.edit ) ? ' (' + esc( MicroapiForm.unitText( it.edit )) + ')' : '');
        const box = this.el( '<div class="mb-2"></div>' );
        const table = this.el( '<table class="table table-sm table-striped mb-0" data-pair="' + lp + '|' + sp + '">' +
            '<thead><tr><th>' + head( longItem ) + '</th><th>' + head( shortItem ) + '</th><th></th><th></th></tr></thead><tbody></tbody></table>' );
        box.appendChild( table );
        const gap = relation == 'equal' ? 0 : 1;
        const draw = ( lv, sv ) => {
            const n = lv.length;
            table.querySelector( 'tbody' ).innerHTML = lv.map( (v, i) => {
                const hasBand = i < n - gap;
                return '<tr><td><input type="number" class="form-control form-control-sm"' + this.inputAttrs( longItem, lp, i ) +
                    ' value="' + (v ?? '') + '"/></td><td>' +
                    (hasBand ? '<input type="number" class="form-control form-control-sm"' + this.inputAttrs( shortItem, sp, i ) +
                        ' value="' + (sv[i] ?? '') + '"/>' : '') + '</td>' +
                    '<td class="align-middle"><span role="button" data-act="add" data-i="' + i + '">' + MicroapiForm.icons( 'add' ) + '</span></td>' +
                    '<td class="align-middle">' + (n > 1 ? '<span role="button" data-act="del" data-i="' + i + '">' + MicroapiForm.icons( 'del' ) + '</span>' : '') + '</td></tr>';
            }).join( '' );
        };
        table.addEventListener( 'click', ev => {
            const b = ev.target.closest( '[data-act]' );
            if( ! b ) return;
            const [lv, sv] = this.readPair( table, longItem, shortItem, gap );
            const i = parseInt( b.dataset.i );
            if( b.dataset.act == 'add' ){
                // a new row above this one, starting from this row's values
                lv.splice( i, 0, lv[i] );
                sv.splice( Math.min( i, sv.length ), 0, i < sv.length ? sv[i] : (sv[sv.length - 1] ?? 0) );
            } else {
                lv.splice( i, 1 );
                sv.splice( Math.min( i, sv.length - 1 ), 1 );
            }
            draw( lv, sv );
        });
        draw( longVals || [], shortVals || [] );
        return box;
    }

    // ------------------------------------------------------------ reading values back

    static number( input, type ){
        const s = input.value.trim();
        if( s === '' ) return null;
        const v = type == 'integer' ? parseInt( s, 10 ) : parseFloat( s );
        return Number.isNaN( v ) ? s : v;   // the server says what's wrong with it
    }

    readList( table, type ){
        return Array.from( table.querySelectorAll( 'tbody input' )).map( i => MicroapiForm.number( i, type ));
    }

    readPair( table, longItem, shortItem, gap ){
        const lv = [], sv = [];
        for( const tr of table.querySelectorAll( 'tbody tr' )){
            const inputs = tr.querySelectorAll( 'input' );
            lv.push( MicroapiForm.number( inputs[0], longItem.of ));
            if( inputs.length > 1 ) sv.push( MicroapiForm.number( inputs[1], shortItem.of ));
        }
        return [lv, sv];
    }

    scrapeItems( items, rules, prefix ){
        const out = {};
        const pairs = MicroapiForm.pairs( items, rules );
        for( const item of items ){
            if( item.kind == 'group' ){
                Object.assign( out, this.scrapeItems( item.items, rules, prefix ));
            } else if( item.kind == 'subsystem' ){
                out[item.key] = this.scrapeItems( item.items || [], item.rules || [], prefix + item.key + '.' );
            } else {
                const p = pairs.find( p => p[0] == item.key || p[1] == item.key );
                if( p ){
                    if( item.key != p[0] ) continue;   // read once, with the longer array
                    const longItem = items.find( i => i.key == p[0] ), shortItem = items.find( i => i.key == p[1] );
                    const table = this.container.querySelector( "[data-pair='" + prefix + p[0] + '|' + prefix + p[1] + "']" );
                    [out[p[0]], out[p[1]]] = this.readPair( table, longItem, shortItem, p[2] == 'equal' ? 0 : 1 );
                } else {
                    out[item.key] = this.scrapeField( item, prefix + item.key );
                }
            }
        }
        return out;
    }

    scrapeField( item, path ){
        const c = this.container;
        switch( item.type ){
            case 'number':
            case 'integer':
                return MicroapiForm.number( document.getElementById( this.id( path )), item.type );
            case 'boolean':
                return document.getElementById( this.id( path )).checked;
            case 'enum':
            case 'date':
            case 'string':
                return document.getElementById( this.id( path )).value;
            case 'set':
            case 'array':
                if( item.type == 'set' || item.of == 'enum' ){
                    return Array.from( c.querySelectorAll( "[data-choices='" + path + "'] input:checked" )).map( i => i.value );
                }
                return this.readList( c.querySelector( "[data-list='" + path + "']" ), item.of );
            case 'map': {
                const out = {};
                for( const i of c.querySelectorAll( "[data-map='" + path + "'] input" )){
                    out[i.dataset.key] = MicroapiForm.number( i, item.of );
                }
                return out;
            }
            default:
                // not editable here: send back what we were given
                return this.lookup( path );
        }
    }

    lookup( path ){
        return path.split( '.' ).reduce( (v, k) => v == null ? v : v[k], this.values );
    }
}
